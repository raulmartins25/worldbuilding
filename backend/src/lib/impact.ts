// Propagação de mudanças: quando uma decisão da bíblia muda, acha o que usava a versão antiga (cenas roteirizadas,
// capítulos planejados, capítulos escritos, fichas), pede ao Guardião a correção de cada um e deixa o autor aplicar.
import { sql } from "../db/raw";
import { agentConfig } from "./agentRunner";
import { JSON_ONLY, parseJson, runJsonAgent } from "./jsonAgent";
import { normalizeBrief, sceneBriefText } from "./outline";

const STOP = new Set(("a o as os um uma de do da dos das em no na nos nas por pelo pela para com sem sobre e ou mas que se não já só mais menos muito como quando onde " +
  "ele ela eles elas seu sua seus suas este esta isso isto esse essa aquele aquela ser estar ter haver fazer pode podem deve devem todo toda todos todas outro outra " +
  "entre depois antes ainda sempre nunca também cada porque então assim quem qual quais muito pouco grande pequeno").split(/\s+/));
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Palavras que identificam a decisão antiga: nomes próprios primeiro, depois palavras longas e raras. */
export function keywords(title: string, before: string) {
  const words = `${title} ${before}`.match(/[\p{L}][\p{L}'-]{3,}/gu) ?? [];
  const caps = words.filter((w) => /^\p{Lu}/u.test(w) && !STOP.has(fold(w)));
  const longs = words.filter((w) => w.length >= 6 && !STOP.has(fold(w)));
  const seen = new Set<string>(); const out: string[] = [];
  for (const w of [...caps, ...longs]) { const k = fold(w); if (!seen.has(k)) { seen.add(k); out.push(w); } if (out.length >= 14) break; }
  return out;
}

function excerpts(text: string, kws: string[], max = 3, span = 650) {
  const low = fold(text); const out: string[] = [];
  for (const k of kws) {
    let i = low.indexOf(fold(k));
    while (i >= 0 && out.length < max) {
      const a = Math.max(0, text.lastIndexOf("\n", i - 1) + 1, i - span / 2), b = Math.min(text.length, i + span / 2);
      const ex = text.slice(a, b).trim();
      if (!out.some((o) => o.includes(ex.slice(0, 60)))) out.push(ex);
      i = low.indexOf(fold(k), i + span);
    }
    if (out.length >= max) break;
  }
  return out;
}
const hits = (text: string, kws: string[]) => { const t = fold(text); return kws.filter((k) => t.includes(fold(k))).length; };

interface Cand { ref: string; tipo: "cena" | "capitulo_planejado" | "capitulo" | "ficha"; titulo: string; texto: string; }

async function candidates(pid: string, kws: string[]): Promise<Cand[]> {
  if (!kws.length) return [];
  const out: (Cand & { score: number })[] = [];
  const scenes = await sql`SELECT s.id, s.number, s.title, s.brief, c.number AS cap FROM outline_scenes s JOIN outline_chapters c ON c.id = s.chapter_id
    WHERE s.project_id = ${pid} AND c.node_id IS NULL`;
  for (const s of scenes) {
    const txt = sceneBriefText(normalizeBrief(s.brief));
    const h = hits(txt, kws); if (h) out.push({ ref: String(s.id), tipo: "cena", titulo: `Cap. ${s.cap}, cena ${s.number}: ${s.title}`, texto: txt.slice(0, 2500), score: h });
  }
  const chs = await sql`SELECT id, number, title, summary, change_end FROM outline_chapters WHERE project_id = ${pid} AND node_id IS NULL`;
  for (const c of chs) {
    const txt = `${c.summary}\nMuda no fim: ${c.change_end}`;
    const h = hits(txt, kws); if (h) out.push({ ref: String(c.id), tipo: "capitulo_planejado", titulo: `Cap. ${c.number}: ${c.title} (planejado)`, texto: txt.slice(0, 1500), score: h });
  }
  const nodes = await sql`SELECT id, title, body_text FROM manuscript_nodes WHERE project_id = ${pid} AND kind IN ('chapter', 'scene') AND word_count > 0`;
  for (const n of nodes) {
    const ex = excerpts(String(n.body_text ?? ""), kws);
    if (ex.length) out.push({ ref: String(n.id), tipo: "capitulo", titulo: String(n.title), texto: ex.map((e, i) => `[trecho ${i + 1}] ${e}`).join("\n"), score: ex.length });
  }
  const ents = await sql`SELECT id, title, summary FROM entries WHERE project_id = ${pid} AND status <> 'archived' AND summary IS NOT NULL`;
  for (const e of ents) {
    const h = hits(`${e.title} ${e.summary}`, kws); if (h) out.push({ ref: String(e.id), tipo: "ficha", titulo: String(e.title), texto: String(e.summary).slice(0, 1200), score: h });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 30);
}

function impactMessages(title: string, before: string, after: string, cands: Cand[]) {
  const system = [
    "Você é o GUARDIÃO da bíblia de um romance. Uma decisão mudou. Para cada item da lista, diga se ele ainda usa a versão ANTIGA (está afetado) e, se estiver, proponha a correção mínima para ficar coerente com a NOVA versão, sem mudar mais nada.",
    "Formato da correção por tipo:\n- cena: {\"campos\":{\"campo do roteiro\":\"novo texto completo do campo\"}} (campos possíveis: local, quando, objetivo, obstaculo, em_jogo, virada, resultado, saida, gancho, revela, nao_revelar, regras_mundo, termos, tratamento)\n" +
      "- capitulo_planejado: {\"resumo\":\"novo resumo completo\"}\n- capitulo (texto escrito): {\"trecho\":\"trecho EXATO copiado do texto\",\"substituicao\":\"o trecho reescrito\"}\n- ficha: {\"nota\":\"o que mudou, em 1 ou 2 frases, para anotar na ficha\"}",
    "Só marque como afetado o que realmente contradiz a nova versão. Não invente contradições.",
    `${JSON_ONLY} Formato: {"itens":[{"ref":"id do item","afetado":true,"problema":"o que contradiz, em 1 frase","correcao":{…}}]}`,
  ].join("\n\n");
  const user = [`## Decisão alterada: ${title}`, `### Versão ANTIGA\n${before}`, `### Versão NOVA\n${after}`,
    `## Itens que talvez usem a versão antiga\n${cands.map((c) => `### [${c.tipo}] ${c.titulo} (ref ${c.ref})\n${c.texto}`).join("\n\n")}`].join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

export async function runImpact(id: string, pid: string, userId: string | null) {
  try {
    const [row] = await sql`SELECT item_key, title, before, after FROM change_impacts WHERE id = ${id}`;
    const kws = keywords(String(row.title), String(row.before));
    const cands = await candidates(pid, kws);
    if (!cands.length) { await sql`UPDATE change_impacts SET status = 'done', result = ${sql.json({ itens: [], palavras: kws } as never)}, updated_at = now() WHERE id = ${id}`; return; }
    const cfg = await agentConfig(pid, "guardian");
    const r = await runJsonAgent(cfg, impactMessages(String(row.title), String(row.before), String(row.after), cands), { projectId: pid, userId: userId ?? undefined, action: "impact", maxTokens: 9000 });
    const out = parseJson<{ itens?: any[] }>(r.text);
    const itens = (out.itens ?? []).filter((x) => x?.afetado && x?.ref).map((x) => {
      const c = cands.find((k) => k.ref === String(x.ref));
      return c ? { tipo: c.tipo, ref: c.ref, titulo: c.titulo, problema: String(x.problema ?? "").slice(0, 600), correcao: x.correcao ?? {}, estado: "pendente" } : null;
    }).filter(Boolean);
    await sql`UPDATE change_impacts SET status = 'done', result = ${sql.json({ itens, palavras: kws, analisados: cands.length } as never)}, cost_usd = ${r.costUsd}, updated_at = now() WHERE id = ${id}`;
  } catch (e) {
    await sql`UPDATE change_impacts SET status = 'failed', error = ${((e as Error).message ?? "erro").slice(0, 500)}, updated_at = now() WHERE id = ${id}`;
  }
}

/** Abre a análise de impacto de uma alteração (em segundo plano) e devolve o id. */
export async function startImpact(pid: string, userId: string | null, key: string, title: string, before: string, after: string) {
  if (!before.trim() || before.trim() === after.trim()) return null;
  const [row] = await sql`INSERT INTO change_impacts (project_id, item_key, title, before, after) VALUES (${pid}, ${key}, ${title}, ${before}, ${after}) RETURNING id`;
  void runImpact(row.id as string, pid, userId);
  return row.id as string;
}
