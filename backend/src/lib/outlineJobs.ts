// Tarefas em segundo plano da estrutura: o Arquiteto (arco, capítulos, cenas) e o Diretor de elenco.
// Também monta o contexto (bíblia decidida, arco, capítulos, estado, segredos, promessas) que esses agentes recebem.
import { noOpenHandoff } from "./handoff";
import { sceneTypeCatalog } from "./storyContext";
import { worldDigest } from "./world";
import { sql } from "../db/raw";
import { agentConfig } from "./agentRunner";
import { parseJson, runJsonAgent } from "./jsonAgent";
import { bibleDigest, type BibleItem } from "./studio";
import { STRUCTURES, STRUCTURE_BY_KEY, type Structure } from "./structures";
import { arcMessages, castingMessages, chapterFormText, chaptersMessages, normalizeBrief, normChecks, normTension, normZoom, sceneBriefText, scenesMessages, type OutlineCtx } from "./outline";

const STALE_MIN = 20;
export const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// ───────────── bíblia: gravar decisões tomadas na tela de estrutura ─────────────
export async function recordDecision(pid: string, key: string, title: string, body: string, actor: "autor" | "condutor" = "autor") {
  const [live] = await sql`SELECT id, status, body FROM bible_items WHERE project_id = ${pid} AND key = ${key} AND status IN ('decidido','proposta','aberto')`;
  const section = key.startsWith("personagem.") ? "personagens" : key.split(".")[0] === "estrutura" ? "estrutura" : key.split(".")[0];
  const phase = section === "personagens" ? "elenco" : section === "estrutura" ? "estrutura" : null;
  if (live) {
    if (live.status === "decidido" && String(live.body).trim() === body.trim()) return live.id as string;
    await sql`UPDATE bible_items SET status = 'decidido', body = ${body}, title = ${title}, decided_by = 'autor', priority = NULL, blocks = NULL, updated_at = now() WHERE id = ${live.id}`;
    await sql`INSERT INTO bible_log (project_id, item_id, key, action, before, after, actor) VALUES (${pid}, ${live.id}, ${key}, ${live.status === "decidido" ? "editado" : "decidido"}, ${live.body}, ${body}, ${actor})`;
    return live.id as string;
  }
  const [it] = await sql`INSERT INTO bible_items (project_id, key, section, title, body, status, phase, decided_by)
    VALUES (${pid}, ${key}, ${section}, ${title}, ${body}, 'decidido', ${phase}, 'autor') RETURNING id`;
  await sql`INSERT INTO bible_log (project_id, item_id, key, action, before, after, actor) VALUES (${pid}, ${it.id}, ${key}, 'decidido', NULL, ${body}, ${actor})`;
  return it.id as string;
}

// ───────────── contexto ─────────────
export async function arcRow(pid: string) {
  const [a] = await sql`SELECT structure, beats, status, notes FROM outline_arcs WHERE project_id = ${pid}`;
  return a as { structure: string | null; beats: any[]; status: string; notes: string } | undefined;
}

export function arcText(a?: { structure: string | null; beats: any[]; status: string }) {
  if (!a) return "(sem arco ainda)";
  const st = a.structure ? STRUCTURE_BY_KEY.get(a.structure)?.name ?? a.structure : "?";
  return `Estrutura: ${st} (${a.status === "decidido" ? "aprovado" : "PROPOSTA"})\n` +
    (a.beats ?? []).map((b: any) => `- ${b.nome} (~${Math.round((Number(b.pct) || 0) * 100)}%, cap. ${b.capitulo ?? "?"}): ${b.resumo}`).join("\n");
}

export async function chaptersText(pid: string, withScenes = true) {
  const chs = await sql`SELECT id, number, title, pov, summary, change_end, beat, story_date, status, target_words, zoom, tension FROM outline_chapters WHERE project_id = ${pid} ORDER BY number`;
  if (!chs.length) return "";
  const scenes = withScenes ? await sql`SELECT chapter_id, number, title, brief FROM outline_scenes WHERE project_id = ${pid} ORDER BY number` : [];
  return chs.map((c) => {
    const head = `Cap. ${c.number} — ${c.title}${c.pov ? ` [POV: ${c.pov}]` : ""}${c.beat ? ` (${c.beat})` : ""}${c.story_date ? ` · ${c.story_date}` : ""}${c.status === "proposta" ? " (proposta)" : ""}\n  ${c.summary}${c.change_end ? `\n  Muda no fim: ${c.change_end}` : ""}${chapterFormText(c) ? `\n  Forma: ${chapterFormText(c)}` : ""}`;
    const sc = scenes.filter((s) => s.chapter_id === c.id).map((s) => `  · cena ${s.number}: ${s.title}${(s.brief?.presentes ?? []).length ? ` — com ${(s.brief.presentes as any[]).map((p) => p.nome).join(", ")}` : ""}`);
    return [head, ...sc].join("\n");
  }).join("\n");
}

export async function statesBefore(pid: string, chapter: number) {
  const rows = await sql`SELECT DISTINCT ON (lower(name)) name, chapter_number, location, physical, emotional, power, items, knows, source FROM char_states
    WHERE project_id = ${pid} AND chapter_number < ${chapter} ORDER BY lower(name), chapter_number DESC`;
  return rows.map((r) => `- ${r.name} (fim do cap. ${r.chapter_number}${r.source === "arquivista" ? ", do texto aprovado" : ""}): ` +
    [r.location && `onde: ${r.location}`, r.physical && `corpo: ${r.physical}`, r.emotional && `emoção: ${r.emotional}`, r.power && `poder: ${r.power}`, r.items && `itens: ${r.items}`, r.knows && `sabe: ${r.knows}`].filter(Boolean).join("; ")).join("\n");
}

/** Quem sabe o segredo e desde quando (aceita também o formato antigo, só com o nome). */
const knownBy = (v: unknown): { nome: string; desde: number }[] => (Array.isArray(v) ? v : [])
  .map((k: any) => (typeof k === "string" ? { nome: k, desde: 0 } : { nome: String(k?.nome ?? ""), desde: Number(k?.desde) || 0 })).filter((k) => k.nome.trim());

export async function secretsText(pid: string) {
  const rows = await sql`SELECT title, truth, known_by, reader_learns, status FROM story_secrets WHERE project_id = ${pid} ORDER BY coalesce(reader_learns, 999)`;
  return rows.map((s) => `- ${s.title}: ${s.truth} Sabem: ${knownBy(s.known_by).map((k) => `${k.nome} (${k.desde ? `desde o cap. ${k.desde}` : "desde antes do livro"})`).join(", ") || "ninguém além do autor"}. O leitor descobre: ${s.reader_learns != null ? `cap. ${s.reader_learns}` : "não definido"}${s.status === "revelado" ? " (já revelado)" : ""}.`).join("\n");
}

const hasName = (text: string, name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(text);

/** Para quem escreve: os segredos que envolvem quem está em cena, com quem já sabe, quem descobre aqui, quem ainda não sabe e onde está o leitor. */
export async function secretsForScene(pid: string, chapter: number, cast: string[]) {
  if (!cast.length) return "";
  const rows = await sql`SELECT title, truth, known_by, reader_learns, status FROM story_secrets WHERE project_id = ${pid} ORDER BY coalesce(reader_learns, 999), title`;
  const out: string[] = [];
  for (const s of rows) {
    const kb = knownBy(s.known_by);
    const about = `${s.title} ${s.truth} ${kb.map((k) => k.nome).join(" ")}`;
    if (!cast.some((n) => hasName(about, n))) continue;
    const who = (n: string) => kb.find((k) => hasName(k.nome, n));
    // o que ninguém em cena sabe e o leitor também não fica de fora: não há como errar com o que não se conhece
    const open = s.status === "revelado" || (s.reader_learns != null && Number(s.reader_learns) <= chapter);
    if (!open && !cast.some((n) => { const k = who(n); return !!k && k.desde <= chapter; })) continue;
    const names = (l: { nome: string }[]) => l.map((k) => k.nome).join(", ");
    const known = kb.filter((k) => !k.desde || k.desde < chapter), now = kb.filter((k) => k.desde && k.desde === chapter);
    const no = cast.filter((n) => { const k = who(n); return !k || k.desde > chapter; });
    const rl = s.reader_learns == null ? null : Number(s.reader_learns);
    const reader = s.status === "revelado" || (rl != null && rl < chapter) ? "O leitor já sabe."
      : rl === chapter ? "O leitor descobre NESTE capítulo, na cena em que o roteiro mandar."
      : `O leitor ainda NÃO sabe${rl == null ? " (sem capítulo marcado para descobrir)" : ` (só no cap. ${rl})`}: não conte nem insinue além do que o roteiro pede.`;
    out.push([`- ${s.title}: ${s.truth}`, known.length && `Já sabem: ${names(known)}.`, now.length && `Descobre neste capítulo: ${names(now)}.`,
      no.length && `Em cena e ainda NÃO sabem: ${no.join(", ")}.`, reader].filter(Boolean).join(" "));
  }
  return out.join("\n");
}

/** As pontas de um capítulo roteirizado: como acaba o anterior, quando este começa e como começa o seguinte. */
export interface ChapterEdges { prev: string; start: string; next: string; }
export async function chapterEdges(pid: string, outlineChapterId?: string | null): Promise<ChapterEdges> {
  const none = { prev: "", start: "", next: "" };
  if (!outlineChapterId) return none;
  const [c] = await sql`SELECT number FROM outline_chapters WHERE id = ${outlineChapterId} AND project_id = ${pid}`;
  if (!c) return none;
  const scene = async (number: number, last: boolean) => {
    const [r] = await sql`SELECT c.title, c.pov, s.brief FROM outline_chapters c JOIN outline_scenes s ON s.chapter_id = c.id
      WHERE c.project_id = ${pid} AND c.number = ${number} ORDER BY s.number ${last ? sql`DESC` : sql`ASC`} LIMIT 1`;
    return r ? { title: String(r.title), b: normalizeBrief(r.brief), pov: String(r.brief?.pov || r.pov || "") } : null;
  };
  const line = (l: (string | false | undefined)[]) => l.filter(Boolean).join("\n");
  const when = (b: { quando?: string; hora?: string }) => [b.quando, b.hora].filter(Boolean).join(" ");
  const p = await scene(Number(c.number) - 1, true), me = await scene(Number(c.number), false), n = await scene(Number(c.number) + 1, false);
  return {
    prev: p ? line([`"${p.title}"`, p.pov && `Ponto de vista: ${p.pov}`, p.b.local && `Onde: ${p.b.local}`, when(p.b) && `Quando: ${when(p.b)}`, p.b.gancho && `Acaba em: ${p.b.gancho}`]) : "",
    start: me ? line([when(me.b) && `Quando: ${when(me.b)}`, me.b.tempo_desde_anterior && `Tempo desde a cena anterior: ${me.b.tempo_desde_anterior}`]) : "",
    next: n ? line([`"${n.title}"`, n.pov && `Ponto de vista: ${n.pov}`, n.b.local && `Onde: ${n.b.local}`, when(n.b) && `Quando: ${when(n.b)}`, n.b.batidas?.[0] && `Começa com: ${n.b.batidas[0].acao.slice(0, 500)}`]) : "",
  };
}

/** Os roteiros das cenas de um capítulo, em ordem, para quem revisa. */
export async function chapterScript(outlineChapterId?: string | null) {
  if (!outlineChapterId) return "";
  const sc = await sql`SELECT number, title, brief FROM outline_scenes WHERE chapter_id = ${outlineChapterId} ORDER BY number`;
  return sc.map((s) => `## Cena ${s.number}: ${s.title}\n${sceneBriefText(normalizeBrief(s.brief))}`).join("\n\n");
}

export async function promisesText(pid: string) {
  const rows = await sql`SELECT title, kind, planted_chapter, payoff_chapter, status FROM story_promises WHERE project_id = ${pid} ORDER BY coalesce(planted_chapter, 999)`;
  return rows.map((p) => `- ${p.title} (${p.kind}): plantada no cap. ${p.planted_chapter ?? "?"}, paga no cap. ${p.payoff_chapter ?? "?"} — ${p.status}`).join("\n");
}

export async function characterNames(pid: string) {
  const e = (await sql`SELECT title FROM entries WHERE project_id = ${pid} AND type = 'character'`).map((r) => String(r.title));
  const b = (await sql`SELECT key, body FROM bible_items WHERE project_id = ${pid} AND status = 'decidido' AND key LIKE 'personagem.%.nome'`).map((r) => String(r.body).split(/\s+—\s+|\n/)[0].trim());
  return [...new Set([...e, ...b].filter(Boolean))];
}

export async function outlineCtx(pid: string, firstChapter = 1): Promise<OutlineCtx> {
  const items = (await sql`SELECT id, key, section, title, body, status, priority, blocks, phase FROM bible_items WHERE project_id = ${pid} AND status = 'decidido' ORDER BY section, created_at`) as unknown as BibleItem[];
  const chars = await sql`SELECT title, summary FROM entries WHERE project_id = ${pid} AND type = 'character' ORDER BY importance DESC, title LIMIT 60`;
  const tam = items.filter((i) => ["intencao.tamanho", "estilo.capitulo"].includes(i.key)).map((i) => `${i.title}: ${i.body}`).join("\n");
  return {
    bible: bibleDigest(items, 45000), arc: arcText(await arcRow(pid)), chapters: await chaptersText(pid),
    states: await statesBefore(pid, firstChapter), secrets: await secretsText(pid), promises: await promisesText(pid),
    characters: chars.map((c) => `- ${c.title}${c.summary ? `: ${String(c.summary).slice(0, 300)}` : ""}`).join("\n"), tamanho: tam,
    world: await worldDigest(pid, 9000), guides: await sceneTypeCatalog(pid),
  };
}

/** Palavras por capítulo: do tópico "Tamanho do capítulo" da bíblia, senão 3.000. */
async function wordsPerChapter(pid: string) {
  const [i] = await sql`SELECT body FROM bible_items WHERE project_id = ${pid} AND key = 'estilo.capitulo' AND status = 'decidido'`;
  const m = String(i?.body ?? "").replace(/\./g, "").match(/(\d{3,5})/);
  const n = m ? Number(m[1]) : 3000;
  return Math.max(800, Math.min(12000, n));
}

/** A estrutura escolhida: pedida na tarefa, gravada no arco ou decidida na conversa (pelo nome). */
async function pickStructure(pid: string, wanted?: string): Promise<Structure> {
  if (wanted && STRUCTURE_BY_KEY.has(wanted)) return STRUCTURE_BY_KEY.get(wanted)!;
  const byName = (txt: string) => STRUCTURES.find((s) => fold(txt).includes(fold(s.name)) || fold(txt).includes(s.key));
  if (wanted) { const s = byName(wanted); if (s) return s; }
  const a = await arcRow(pid);
  if (a?.structure && STRUCTURE_BY_KEY.has(a.structure)) return STRUCTURE_BY_KEY.get(a.structure)!;
  const [i] = await sql`SELECT body FROM bible_items WHERE project_id = ${pid} AND key = 'estrutura.modelo' AND status IN ('decidido','proposta')`;
  return (i && byName(String(i.body))) || STRUCTURE_BY_KEY.get("three_act")!;
}

/** Continuidade registrada para revisar um capítulo: estado dos personagens antes dele, segredos (com quem sabe desde quando
 *  e quando o leitor descobre), promessas e o que o roteiro manda NÃO revelar. Vazio se o mundo não usa a Estrutura. */
export async function continuityFor(pid: string, chapter: number, outlineChapterId?: string | null) {
  const states = await statesBefore(pid, chapter);
  const secrets = await secretsText(pid);
  const promises = await promisesText(pid);
  let hold = "";
  if (outlineChapterId) {
    const sc = await sql`SELECT number, brief FROM outline_scenes WHERE chapter_id = ${outlineChapterId} ORDER BY number`;
    hold = sc.filter((s) => s.brief?.nao_revelar).map((s) => `- cena ${s.number}: ${s.brief.nao_revelar}`).join("\n");
  }
  if (!states && !secrets && !promises && !hold) return "";
  return [`Este é o capítulo ${chapter} do livro.`,
    states && `### Estado dos personagens ANTES deste capítulo\n${states}`,
    secrets && `### Segredos (quem sabe desde qual capítulo; quando o leitor descobre)\n${secrets}`,
    promises && `### Promessas e pagamentos\n${promises}`,
    hold && `### O roteiro manda NÃO revelar ainda\n${hold}`,
    "Aponte também: personagem que sabe algo antes do capítulo em que descobriu; segredo revelado ao leitor antes do capítulo marcado; ferimento, cansaço, objeto, arma ou lugar que contradiz o estado registrado; promessa paga sem ter sido plantada.",
  ].filter(Boolean).join("\n\n");
}

// ───────────── tarefas ─────────────
export interface JobInput { estrutura?: string; quantidade?: number; capitulos?: number[]; instrucao?: string; foco?: string; fromChat?: boolean; }

async function finish(id: string, result: unknown, cost: number) {
  await sql`UPDATE outline_jobs SET status = 'done', result = ${sql.json(result as never)}, cost_usd = ${cost}, updated_at = now() WHERE id = ${id}`;
}

async function runArc(pid: string, userId: string, input: JobInput) {
  if (input.fromChat && (await arcRow(pid))?.status === "decidido")
    throw new Error("O arco já está aprovado. Para refazer, use \"Trocar estrutura / refazer\" na tela Roteiro.");
  const structure = await pickStructure(pid, input.estrutura);
  const ctx = await outlineCtx(pid);
  const cfg = await agentConfig(pid, "architect");
  const r = await runJsonAgent(cfg, arcMessages(cfg, ctx, structure, input.instrucao), { projectId: pid, userId, action: "outline_arc", maxTokens: 7000 });
  const out = parseJson<{ capitulos_total?: number; momentos?: any[]; checagens?: unknown }>(r.text);
  const beats = (out.momentos ?? []).filter((m) => m?.nome || m?.chave).slice(0, 30).map((m) => {
    const ref = structure.beats.find((b) => b.key === m.chave || fold(b.name) === fold(String(m.nome ?? "")));
    return { chave: String(m.chave ?? ref?.key ?? ""), nome: String(m.nome ?? ref?.name ?? ""), pct: Number(m.pct ?? ref?.pct ?? 0), resumo: String(m.resumo ?? "").slice(0, 1500), capitulo: Number(m.capitulo) || null };
  });
  if (!beats.length) throw new Error("O Arquiteto não devolveu os momentos do arco.");
  const total = Math.max(3, Math.min(120, Math.round(Number(out.capitulos_total) || 20)));
  await sql`INSERT INTO outline_arcs (project_id, structure, beats, status, notes) VALUES (${pid}, ${structure.key}, ${sql.json(beats as never)}, 'proposta', ${`capitulos_total=${total}`})
    ON CONFLICT (project_id) DO UPDATE SET structure = EXCLUDED.structure, beats = EXCLUDED.beats, status = 'proposta', notes = EXCLUDED.notes, updated_at = now()`;
  return { result: { estrutura: structure.key, capitulos_total: total, momentos: beats.length, checagens: normChecks(out.checagens) }, cost: r.costUsd };
}

async function runChapters(pid: string, userId: string, input: JobInput) {
  const [{ n: decided }] = await sql`SELECT count(*)::int AS n FROM outline_chapters WHERE project_id = ${pid} AND (status = 'decidido' OR node_id IS NOT NULL)`;
  if (decided > 0) throw new Error("Já há capítulos aprovados ou escritos. Para refazer a lista, volte esses capítulos para proposta ou edite a lista à mão.");
  const a = await arcRow(pid);
  const total = Math.max(3, Math.min(120, Math.round(Number(input.quantidade) || Number(String(a?.notes ?? "").match(/capitulos_total=(\d+)/)?.[1]) || 20)));
  const words = await wordsPerChapter(pid);
  const ctx = await outlineCtx(pid);
  const cfg = await agentConfig(pid, "architect");
  const r = await runJsonAgent(cfg, chaptersMessages(cfg, ctx, total, words, input.instrucao), { projectId: pid, userId, action: "outline_chapters", maxTokens: Math.min(32000, 3000 + total * 420) });
  const out = parseJson<{ capitulos?: any[]; segredos?: any[]; promessas?: any[]; checagens?: unknown }>(r.text);
  const caps = (out.capitulos ?? []).filter((c) => c?.titulo || c?.resumo).slice(0, 120);
  if (!caps.length) throw new Error("O Arquiteto não devolveu capítulos.");
  await sql.begin(async (tx) => {
    await tx`DELETE FROM outline_chapters WHERE project_id = ${pid} AND status = 'proposta' AND node_id IS NULL`;
    let i = 0;
    for (const c of caps) {
      i++;
      const w = Math.round(Number(c.palavras)) || words;
      const cw = Math.max(Math.round(words * 0.4), Math.min(Math.round(words * 2), w));
      await tx`INSERT INTO outline_chapters (project_id, number, title, pov, summary, change_end, beat, story_date, target_words, zoom, tension, status)
        VALUES (${pid}, ${i}, ${String(c.titulo ?? `Capítulo ${i}`).slice(0, 200)}, ${String(c.pov ?? "").slice(0, 120)}, ${String(c.resumo ?? "").slice(0, 3000)},
          ${String(c.muda ?? "").slice(0, 1500)}, ${String(c.momento ?? "").slice(0, 200)}, ${String(c.quando ?? "").slice(0, 200)}, ${Math.max(300, Math.min(12000, cw))},
          ${normZoom(c.zoom)}, ${normTension(c.temperatura)}, 'proposta')`;
    }
    const haveS = new Set((await tx`SELECT lower(title) AS t FROM story_secrets WHERE project_id = ${pid}`).map((x) => String(x.t)));
    for (const s of (out.segredos ?? []).slice(0, 20)) {
      const t = String(s?.titulo ?? "").trim().slice(0, 200);
      if (!t || haveS.has(t.toLowerCase())) continue;
      const kb = (Array.isArray(s.quem_sabe) ? s.quem_sabe : []).filter((k: any) => k?.nome).map((k: any) => ({ nome: String(k.nome).slice(0, 120), desde: Number(k.desde) || 0 }));
      await tx`INSERT INTO story_secrets (project_id, title, truth, known_by, reader_learns) VALUES (${pid}, ${t}, ${String(s.verdade ?? "").slice(0, 2000)}, ${tx.json(kb as never)}, ${Number(s.leitor_descobre) || null})`;
    }
    const haveP = new Set((await tx`SELECT lower(title) AS t FROM story_promises WHERE project_id = ${pid}`).map((x) => String(x.t)));
    for (const p of (out.promessas ?? []).slice(0, 40)) {
      const t = String(p?.titulo ?? "").trim().slice(0, 200);
      if (!t || haveP.has(t.toLowerCase())) continue;
      const kind = ["pista", "misterio", "promessa", "objeto"].includes(p.tipo) ? p.tipo : "pista";
      await tx`INSERT INTO story_promises (project_id, title, kind, planted_chapter, payoff_chapter) VALUES (${pid}, ${t}, ${kind}, ${Number(p.plantada) || null}, ${Number(p.paga) || null})`;
    }
  });
  return { result: { capitulos: caps.length, segredos: (out.segredos ?? []).length, promessas: (out.promessas ?? []).length, checagens: normChecks(out.checagens) }, cost: r.costUsd };
}

async function runScenes(pid: string, userId: string, input: JobInput) {
  const nums = [...new Set((input.capitulos ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b).slice(0, 4);
  let chs: any[] = nums.length
    ? await sql`SELECT id, number, title, pov, summary, change_end, beat, story_date, target_words, zoom, tension FROM outline_chapters WHERE project_id = ${pid} AND number = ANY(${nums}) ORDER BY number`
    : await sql`SELECT c.id, c.number, c.title, c.pov, c.summary, c.change_end, c.beat, c.story_date, c.target_words, c.zoom, c.tension FROM outline_chapters c
        WHERE c.project_id = ${pid} AND c.node_id IS NULL AND NOT EXISTS (SELECT 1 FROM outline_scenes s WHERE s.chapter_id = c.id) ORDER BY c.number LIMIT 3`;
  const locked = new Set((await sql`SELECT DISTINCT chapter_id FROM outline_scenes WHERE project_id = ${pid} AND status = 'decidido'`).map((r) => String(r.chapter_id)));
  chs = chs.filter((c) => !locked.has(String(c.id)));
  if (!chs.length) throw new Error("Não há capítulos para roteirizar (os pedidos já têm cenas aprovadas, ou a lista de capítulos está vazia).");
  const words = Number(chs[0].target_words) || (await wordsPerChapter(pid));
  const ctx = await outlineCtx(pid, Number(chs[0].number));
  const targets = chs.map((c) => `Cap. ${c.number} — ${c.title}${c.pov ? ` [POV: ${c.pov}]` : ""}${c.beat ? ` (${c.beat})` : ""}${c.story_date ? ` · ${c.story_date}` : ""}\n${c.summary}${c.change_end ? `\nMuda no fim: ${c.change_end}` : ""}\nForma: ${chapterFormText({ ...c, target_words: c.target_words || words })}`).join("\n\n");
  const cfg = await agentConfig(pid, "architect");
  const r = await runJsonAgent(cfg, scenesMessages(cfg, ctx, targets, words, input.instrucao), { projectId: pid, userId, action: "outline_scenes", maxTokens: Math.min(32000, 4000 + chs.length * 5500) });
  const out = parseJson<{ capitulos?: any[]; estados_fim?: any[]; checagens?: unknown }>(r.text);
  let made = 0;
  await sql.begin(async (tx) => {
    for (const oc of out.capitulos ?? []) {
      const ch = chs.find((c) => Number(c.number) === Number(oc?.numero));
      if (!ch) continue;
      const scenes = (Array.isArray(oc.cenas) ? oc.cenas : []).slice(0, 8);
      if (!scenes.length) continue;
      await tx`DELETE FROM outline_scenes WHERE chapter_id = ${ch.id} AND status = 'proposta'`;
      let k = 0;
      for (const s of scenes) {
        k++;
        const brief = normalizeBrief(s);
        await tx`INSERT INTO outline_scenes (chapter_id, project_id, number, title, status, brief) VALUES (${ch.id}, ${pid}, ${k}, ${brief.titulo || `Cena ${k}`}, 'proposta', ${tx.json(brief as never)})`;
        made++;
      }
    }
    for (const e of (out.estados_fim ?? []).slice(0, 80)) {
      const name = String(e?.personagem ?? "").trim().slice(0, 120);
      const cap = Number(e?.capitulo);
      if (!name || !chs.some((c) => Number(c.number) === cap)) continue;
      await tx`INSERT INTO char_states (project_id, name, chapter_number, location, physical, emotional, power, items, knows, source)
        VALUES (${pid}, ${name}, ${cap}, ${String(e.onde ?? "")}, ${String(e.fisico ?? "")}, ${String(e.emocional ?? "")}, ${String(e.poder ?? "")}, ${String(e.itens ?? "")}, ${String(e.sabe ?? "")}, 'roteiro')
        ON CONFLICT (project_id, lower(name), chapter_number) DO UPDATE SET location = EXCLUDED.location, physical = EXCLUDED.physical, emotional = EXCLUDED.emotional,
          power = EXCLUDED.power, items = EXCLUDED.items, knows = EXCLUDED.knows, updated_at = now()
        WHERE char_states.source = 'roteiro'`;
    }
  });
  if (!made) throw new Error("O Arquiteto não devolveu cenas.");
  return { result: { capitulos: chs.map((c) => Number(c.number)), cenas: made, checagens: normChecks(out.checagens) }, cost: r.costUsd };
}

async function runCasting(pid: string, userId: string, input: JobInput) {
  const ctx = await outlineCtx(pid);
  const names = await characterNames(pid);
  const cfg = await agentConfig(pid, "casting");
  const r = await runJsonAgent(cfg, castingMessages(cfg, ctx, names, input.foco || input.instrucao), { projectId: pid, userId, action: "outline_casting", maxTokens: 14000 });
  const out = parseJson<{ candidatos?: any[] }>(r.text);
  const cands = (out.candidatos ?? []).filter((c) => c?.nome).slice(0, 8).map((c) => ({ ...c, estado: "pendente" }));
  if (!cands.length) throw new Error("O Diretor de elenco não devolveu candidatos.");
  return { result: { candidatos: cands }, cost: r.costUsd };
}

const RUNNERS: Record<string, (pid: string, userId: string, input: JobInput) => Promise<{ result: unknown; cost: number }>> = {
  arco: runArc, capitulos: runChapters, cenas: runScenes, elenco: runCasting,
};
export const JOB_LABEL: Record<string, string> = { arco: "Arco do livro", capitulos: "Lista de capítulos", cenas: "Roteiro de cenas", elenco: "Sugestões de elenco" };

export async function startOutlineJob(pid: string, userId: string, kind: string, input: JobInput) {
  if (!RUNNERS[kind]) throw Object.assign(new Error("Tarefa desconhecida."), { statusCode: 400 });
  await sql`UPDATE outline_jobs SET status = 'failed', error = 'interrompido', updated_at = now() WHERE project_id = ${pid} AND status = 'running' AND created_at < now() - make_interval(mins => ${STALE_MIN}) AND ${noOpenHandoff(pid)}`;
  const [busy] = await sql`SELECT id FROM outline_jobs WHERE project_id = ${pid} AND status = 'running' LIMIT 1`;
  if (busy) throw Object.assign(new Error("O Arquiteto já está trabalhando numa tarefa. Espere terminar."), { statusCode: 409 });
  const [job] = await sql`INSERT INTO outline_jobs (project_id, user_id, kind, input) VALUES (${pid}, ${userId}, ${kind}, ${sql.json(input as never)}) RETURNING id, kind, status, input, created_at`;
  void (async () => {
    try {
      const { result, cost } = await RUNNERS[kind](pid, userId, input);
      await finish(job.id as string, result, cost);
    } catch (e) {
      await sql`UPDATE outline_jobs SET status = 'failed', error = ${((e as Error).message ?? "erro").slice(0, 500)}, updated_at = now() WHERE id = ${job.id}`;
    }
  })();
  return job;
}
