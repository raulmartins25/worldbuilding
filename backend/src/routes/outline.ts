// Estrutura e roteiro: arco → capítulos → cenas (cada camada aprovada pelo autor), estado dos personagens,
// segredos, promessas, sugestões do Diretor de elenco e o atalho para escrever um capítulo roteirizado.
import { noOpenHandoff } from "../lib/handoff";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError, requireProject } from "../lib/guard";
import { STRUCTURES, STRUCTURE_BY_KEY } from "../lib/structures";
import { continuity } from "../lib/continuity";
import { chapterFormText, normalizeBrief, normTension, normZoom } from "../lib/outline";
import { JOB_LABEL, arcText, recordDecision, startOutlineJob, fold } from "../lib/outlineJobs";
import { upsertEntries, linkEntries } from "../lib/worldWriter";
import { startChapterJob } from "./chapters";

const DEFAULT_REVIEWERS = ["continuity", "world_rules", "dialogue", "prose", "structure", "repetition", "critic"] as const;
const slug = (s: string) => fold(s).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "personagem";

async function chapterOf(pid: string, id: string) {
  const [c] = await sql`SELECT * FROM outline_chapters WHERE id = ${id} AND project_id = ${pid}`;
  if (!c) throw httpError(404, "Capítulo não encontrado.");
  return c;
}

/** Depois de aprovar uma camada, a bíblia registra (é isso que o Condutor lê e o que marca a fase de estrutura). */
async function syncBible(pid: string) {
  const a = await sql`SELECT status FROM outline_arcs WHERE project_id = ${pid}`;
  const [arc] = await sql`SELECT structure, beats, status FROM outline_arcs WHERE project_id = ${pid}`;
  if (a.length && arc.status === "decidido") await recordDecision(pid, "estrutura.arco", "Arco do livro", arcText(arc as never));
  const chs = await sql`SELECT number, title, status, (SELECT count(*)::int FROM outline_scenes s WHERE s.chapter_id = c.id AND s.status = 'decidido') AS sd FROM outline_chapters c WHERE project_id = ${pid} ORDER BY number`;
  if (chs.length && chs.every((c) => c.status === "decidido"))
    await recordDecision(pid, "estrutura.capitulos", "Lista de capítulos", `${chs.length} capítulos aprovados:\n${chs.map((c) => `${c.number}. ${c.title}`).join("\n")}`);
  const withScenes = chs.filter((c) => c.sd > 0);
  if (withScenes.length) await recordDecision(pid, "estrutura.roteiro", "Roteiro de cenas", `Capítulos com roteiro aprovado: ${withScenes.map((c) => c.number).join(", ")}`);
}

export async function outlineRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/projects/:pid/outline", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const [arc] = await sql`SELECT structure, beats, status, notes, updated_at FROM outline_arcs WHERE project_id = ${pid}`;
    const chapters = await sql`SELECT c.id, c.number, c.title, c.pov, c.summary, c.change_end, c.beat, c.story_date, c.target_words, c.zoom, c.tension, c.status, c.notes, c.node_id, c.job_id,
      j.status AS job_status FROM outline_chapters c LEFT JOIN chapter_jobs j ON j.id = c.job_id WHERE c.project_id = ${pid} ORDER BY c.number`;
    const scenes = await sql`SELECT id, chapter_id, number, title, status, brief FROM outline_scenes WHERE project_id = ${pid} ORDER BY number`;
    const states = await sql`SELECT id, name, chapter_number, location, physical, emotional, power, items, knows, source FROM char_states WHERE project_id = ${pid} ORDER BY lower(name), chapter_number`;
    const secrets = await sql`SELECT id, title, truth, known_by, reader_learns, status FROM story_secrets WHERE project_id = ${pid} ORDER BY coalesce(reader_learns, 999), title`;
    const promises = await sql`SELECT id, title, kind, planted_chapter, payoff_chapter, status, notes FROM story_promises WHERE project_id = ${pid} ORDER BY coalesce(planted_chapter, 999), title`;
    await sql`UPDATE outline_jobs SET status = 'failed', error = 'interrompido', updated_at = now() WHERE project_id = ${pid} AND status = 'running' AND created_at < now() - interval '20 minutes' AND ${noOpenHandoff(pid)}`;
    const jobs = await sql`SELECT id, kind, status, input, result, cost_usd::float AS cost, error, created_at FROM outline_jobs WHERE project_id = ${pid} ORDER BY created_at DESC LIMIT 12`;
    return {
      arc: arc ?? null,
      chapters: chapters.map((c) => ({ ...c, scenes: scenes.filter((s) => s.chapter_id === c.id) })),
      states, secrets, promises, jobs, jobLabels: JOB_LABEL, continuity: await continuity(pid),
      structures: STRUCTURES.map((s) => ({ key: s.key, name: s.name, summary: s.summary, bestFor: s.bestFor, beats: s.beats })),
    };
  });

  // capítulos planejados que ainda não têm texto (para a lista do Manuscrito e o formulário do Próximo capítulo)
  app.get("/projects/:pid/outline/planned", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const rows = await sql`SELECT c.id, c.number, c.title, c.pov, c.status, c.job_id, j.status AS job_status,
        (SELECT count(*)::int FROM outline_scenes s WHERE s.chapter_id = c.id) AS scenes,
        (SELECT count(*)::int FROM outline_scenes s WHERE s.chapter_id = c.id AND s.status = 'decidido') AS approved
      FROM outline_chapters c LEFT JOIN chapter_jobs j ON j.id = c.job_id
      WHERE c.project_id = ${pid} AND c.node_id IS NULL ORDER BY c.number`;
    return { chapters: rows.map((r) => ({ ...r, ready: r.scenes > 0 && r.scenes === r.approved,
      inProgress: !!r.job_id && !!r.job_status && !["discarded", "failed", "approved"].includes(String(r.job_status)) })) };
  });

  // ── tarefas do Arquiteto e do Diretor de elenco
  app.post("/projects/:pid/outline/jobs", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const b = z.object({
      kind: z.enum(["arco", "capitulos", "cenas", "elenco"]), estrutura: z.string().max(60).optional(), quantidade: z.number().int().min(3).max(120).optional(),
      capitulos: z.array(z.number().int().min(1)).max(4).optional(), instrucao: z.string().max(2000).optional(), foco: z.string().max(2000).optional(),
    }).parse(req.body);
    const { kind, ...input } = b;
    return { job: await startOutlineJob(pid, req.user.sub, kind, input) };
  });

  app.get("/projects/:pid/outline/jobs/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    const [j] = await sql`SELECT id, kind, status, input, result, cost_usd::float AS cost, error, created_at FROM outline_jobs WHERE id = ${id} AND project_id = ${pid}`;
    if (!j) throw httpError(404, "Tarefa não encontrada.");
    return { job: j };
  });

  // ── arco
  app.put("/projects/:pid/outline/arc", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const b = z.object({ structure: z.string().optional(), beats: z.array(z.object({ chave: z.string(), nome: z.string(), pct: z.number(), resumo: z.string(), capitulo: z.number().nullable().optional() })).optional() }).parse(req.body);
    if (b.structure && !STRUCTURE_BY_KEY.has(b.structure)) throw httpError(400, "Estrutura desconhecida.");
    await sql`INSERT INTO outline_arcs (project_id, structure, beats, status) VALUES (${pid}, ${b.structure ?? null}, ${sql.json((b.beats ?? []) as never)}, 'proposta')
      ON CONFLICT (project_id) DO UPDATE SET structure = coalesce(${b.structure ?? null}, outline_arcs.structure),
        beats = ${b.beats ? sql.json(b.beats as never) : sql`outline_arcs.beats`}, status = 'proposta', updated_at = now()`;
    return { ok: true };
  });

  app.post("/projects/:pid/outline/arc/approve", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const [r] = await sql`UPDATE outline_arcs SET status = 'decidido', updated_at = now() WHERE project_id = ${pid} AND jsonb_array_length(beats) > 0 RETURNING structure`;
    if (!r) throw httpError(409, "Não há arco para aprovar.");
    await recordDecision(pid, "estrutura.modelo", "Estrutura narrativa", STRUCTURE_BY_KEY.get(String(r.structure))?.name ?? String(r.structure));
    await syncBible(pid);
    return { ok: true };
  });

  // ── capítulos
  app.post("/projects/:pid/outline/chapters", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const b = z.object({ after: z.number().int().min(0).optional(), title: z.string().max(200).default("Novo capítulo") }).parse(req.body ?? {});
    const [{ max }] = await sql`SELECT coalesce(max(number), 0)::int AS max FROM outline_chapters WHERE project_id = ${pid}`;
    const pos = Math.min(b.after ?? max, max) + 1;
    await sql`UPDATE outline_chapters SET number = number + 1 WHERE project_id = ${pid} AND number >= ${pos}`;
    const [c] = await sql`INSERT INTO outline_chapters (project_id, number, title, status) VALUES (${pid}, ${pos}, ${b.title}, 'proposta') RETURNING id`;
    return { id: c.id };
  });

  app.put("/projects/:pid/outline/chapters/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    const c = await chapterOf(pid, id);
    const b = z.object({
      title: z.string().max(200).optional(), pov: z.string().max(120).optional(), summary: z.string().max(4000).optional(), change_end: z.string().max(2000).optional(),
      beat: z.string().max(200).optional(), story_date: z.string().max(200).optional(), target_words: z.number().int().min(300).max(12000).nullable().optional(), notes: z.string().max(4000).optional(),
      zoom: z.enum(["", "panoramico", "equilibrado", "close"]).optional(), tension: z.number().int().min(1).max(5).nullable().optional(),
    }).parse(req.body);
    await sql`UPDATE outline_chapters SET title = ${b.title ?? c.title}, pov = ${b.pov ?? c.pov}, summary = ${b.summary ?? c.summary}, change_end = ${b.change_end ?? c.change_end},
      beat = ${b.beat ?? c.beat}, story_date = ${b.story_date ?? c.story_date}, target_words = ${b.target_words === undefined ? c.target_words : b.target_words}, notes = ${b.notes ?? c.notes},
      zoom = ${b.zoom === undefined ? normZoom(c.zoom) : b.zoom}, tension = ${b.tension === undefined ? normTension(c.tension) : b.tension}, updated_at = now() WHERE id = ${id}`;
    return { ok: true };
  });

  app.post("/projects/:pid/outline/chapters/:id/status", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    await chapterOf(pid, id);
    const b = z.object({ status: z.enum(["proposta", "decidido"]) }).parse(req.body);
    await sql`UPDATE outline_chapters SET status = ${b.status}, updated_at = now() WHERE id = ${id}`;
    await syncBible(pid);
    return { ok: true };
  });

  app.post("/projects/:pid/outline/chapters/approve-all", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    await sql`UPDATE outline_chapters SET status = 'decidido', updated_at = now() WHERE project_id = ${pid}`;
    await syncBible(pid);
    return { ok: true };
  });

  app.delete("/projects/:pid/outline/chapters/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    const c = await chapterOf(pid, id);
    if (c.node_id) throw httpError(409, "Este capítulo já foi escrito; apague-o no Manuscrito.");
    await sql`DELETE FROM outline_chapters WHERE id = ${id}`;
    await sql`UPDATE outline_chapters SET number = number - 1 WHERE project_id = ${pid} AND number > ${c.number}`;
    return { ok: true };
  });

  app.post("/projects/:pid/outline/chapters/:id/move", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    const c = await chapterOf(pid, id);
    const b = z.object({ dir: z.enum(["up", "down"]) }).parse(req.body);
    const other = b.dir === "up" ? c.number - 1 : c.number + 1;
    const [o] = await sql`SELECT id FROM outline_chapters WHERE project_id = ${pid} AND number = ${other}`;
    if (!o) return { ok: true };
    await sql.begin(async (tx) => {
      await tx`UPDATE outline_chapters SET number = -1 WHERE id = ${id}`;
      await tx`UPDATE outline_chapters SET number = ${c.number} WHERE id = ${o.id}`;
      await tx`UPDATE outline_chapters SET number = ${other}, updated_at = now() WHERE id = ${id}`;
    });
    return { ok: true };
  });

  // ── cenas
  app.put("/projects/:pid/outline/scenes/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    const b = z.object({ title: z.string().max(160).optional(), brief: z.record(z.unknown()).optional() }).parse(req.body);
    const [s] = await sql`SELECT id, title, brief FROM outline_scenes WHERE id = ${id} AND project_id = ${pid}`;
    if (!s) throw httpError(404, "Cena não encontrada.");
    const brief = b.brief ? normalizeBrief({ ...(s.brief as object), ...b.brief }) : s.brief;
    await sql`UPDATE outline_scenes SET title = ${b.title ?? s.title}, brief = ${sql.json(brief as never)}, updated_at = now() WHERE id = ${id}`;
    return { ok: true };
  });

  app.post("/projects/:pid/outline/chapters/:id/scenes/status", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    await chapterOf(pid, id);
    const b = z.object({ status: z.enum(["proposta", "decidido"]) }).parse(req.body);
    await sql`UPDATE outline_scenes SET status = ${b.status}, updated_at = now() WHERE chapter_id = ${id}`;
    await syncBible(pid);
    return { ok: true };
  });

  app.delete("/projects/:pid/outline/scenes/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    const [s] = await sql`DELETE FROM outline_scenes WHERE id = ${id} AND project_id = ${pid} RETURNING chapter_id, number`;
    if (s) await sql`UPDATE outline_scenes SET number = number - 1 WHERE chapter_id = ${s.chapter_id} AND number > ${s.number}`;
    return { ok: true };
  });

  // ── segredos e promessas
  const secretBody = z.object({ title: z.string().trim().min(1).max(200), truth: z.string().max(2000).default(""),
    known_by: z.array(z.object({ nome: z.string().max(120), desde: z.number().int().min(0) })).max(30).default([]), reader_learns: z.number().int().min(1).nullable().optional(),
    status: z.enum(["oculto", "revelado"]).default("oculto") });
  app.post("/projects/:pid/outline/secrets", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const b = secretBody.parse(req.body);
    await sql`INSERT INTO story_secrets (project_id, title, truth, known_by, reader_learns, status) VALUES (${pid}, ${b.title}, ${b.truth}, ${sql.json(b.known_by as never)}, ${b.reader_learns ?? null}, ${b.status})`;
    return { ok: true };
  });
  app.put("/projects/:pid/outline/secrets/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    const b = secretBody.parse(req.body);
    await sql`UPDATE story_secrets SET title = ${b.title}, truth = ${b.truth}, known_by = ${sql.json(b.known_by as never)}, reader_learns = ${b.reader_learns ?? null}, status = ${b.status}, updated_at = now() WHERE id = ${id} AND project_id = ${pid}`;
    return { ok: true };
  });
  app.delete("/projects/:pid/outline/secrets/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    await sql`DELETE FROM story_secrets WHERE id = ${id} AND project_id = ${pid}`;
    return { ok: true };
  });

  const promiseBody = z.object({ title: z.string().trim().min(1).max(200), kind: z.enum(["pista", "misterio", "promessa", "objeto"]).default("pista"),
    planted_chapter: z.number().int().min(1).nullable().optional(), payoff_chapter: z.number().int().min(1).nullable().optional(),
    status: z.enum(["aberta", "paga", "abandonada"]).default("aberta"), notes: z.string().max(2000).default("") });
  app.post("/projects/:pid/outline/promises", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const b = promiseBody.parse(req.body);
    await sql`INSERT INTO story_promises (project_id, title, kind, planted_chapter, payoff_chapter, status, notes) VALUES (${pid}, ${b.title}, ${b.kind}, ${b.planted_chapter ?? null}, ${b.payoff_chapter ?? null}, ${b.status}, ${b.notes})`;
    return { ok: true };
  });
  app.put("/projects/:pid/outline/promises/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    const b = promiseBody.parse(req.body);
    await sql`UPDATE story_promises SET title = ${b.title}, kind = ${b.kind}, planted_chapter = ${b.planted_chapter ?? null}, payoff_chapter = ${b.payoff_chapter ?? null}, status = ${b.status}, notes = ${b.notes}, updated_at = now() WHERE id = ${id} AND project_id = ${pid}`;
    return { ok: true };
  });
  app.delete("/projects/:pid/outline/promises/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    await sql`DELETE FROM story_promises WHERE id = ${id} AND project_id = ${pid}`;
    return { ok: true };
  });

  // ── estado dos personagens (o autor corrige)
  app.put("/projects/:pid/outline/states", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const b = z.object({ name: z.string().trim().min(1).max(120), chapter_number: z.number().int().min(0), location: z.string().max(600).default(""), physical: z.string().max(600).default(""),
      emotional: z.string().max(600).default(""), power: z.string().max(600).default(""), items: z.string().max(600).default(""), knows: z.string().max(1200).default("") }).parse(req.body);
    await sql`INSERT INTO char_states (project_id, name, chapter_number, location, physical, emotional, power, items, knows, source)
      VALUES (${pid}, ${b.name}, ${b.chapter_number}, ${b.location}, ${b.physical}, ${b.emotional}, ${b.power}, ${b.items}, ${b.knows}, 'autor')
      ON CONFLICT (project_id, lower(name), chapter_number) DO UPDATE SET location = EXCLUDED.location, physical = EXCLUDED.physical, emotional = EXCLUDED.emotional,
        power = EXCLUDED.power, items = EXCLUDED.items, knows = EXCLUDED.knows, source = 'autor', updated_at = now()`;
    return { ok: true };
  });
  app.delete("/projects/:pid/outline/states/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    await sql`DELETE FROM char_states WHERE id = ${id} AND project_id = ${pid}`;
    return { ok: true };
  });

  // ── Diretor de elenco: aceitar ou dispensar um candidato
  app.post("/projects/:pid/outline/jobs/:id/candidates/:i", async (req) => {
    const { pid, id, i } = req.params as { pid: string; id: string; i: string };
    await requireProject(req.user.sub, pid);
    const b = z.object({ action: z.enum(["aceitar", "dispensar"]) }).parse(req.body);
    const [j] = await sql`SELECT id, result FROM outline_jobs WHERE id = ${id} AND project_id = ${pid} AND kind = 'elenco' AND status = 'done'`;
    const cands = (j?.result?.candidatos ?? []) as any[];
    const c = cands[Number(i)];
    if (!j || !c) throw httpError(404, "Candidato não encontrado.");
    if (c.estado !== "pendente") throw httpError(409, "Este candidato já foi decidido.");
    const touched: string[] = [];
    if (b.action === "aceitar") {
      const name = String(c.nome).trim().slice(0, 120);
      const sl = slug(name);
      const fields: [string, string, unknown][] = [
        ["nome", "nome", name], ["funcao", "função", c.funcao], ["desejo", "desejo", c.desejo], ["medo", "medo", c.medo], ["segredo", "segredo", c.segredo],
        ["voz", "voz", [c.voz, ...(Array.isArray(c.falas) ? c.falas.map((f: string) => `"${f}"`) : [])].filter(Boolean).join("\n")],
        ["aparencia", "aparência", c.aparencia], ["poder", "poder e luta", [c.poder, c.luta].filter(Boolean).join(" · ")], ["arco", "arco", c.arco], ["morte", "morte", c.morte],
        ["relacoes", "relações", (Array.isArray(c.relacoes) ? c.relacoes : []).map((r: any) => `${r.tipo} ${r.com}${r.descricao ? `: ${r.descricao}` : ""}`).join("\n")],
      ];
      for (const [k, label, v] of fields) if (v && String(v).trim()) await recordDecision(pid, `personagem.${sl}.${k}`, `${name} — ${label}`, String(v).trim());
      const [p] = await sql`SELECT user_id FROM projects WHERE id = ${pid}`;
      const ids = await upsertEntries(pid, p.user_id as string, [{ tipo: "character", titulo: name, resumo: c.resumo, detalhes: {
        funcao: c.funcao, desejo: c.desejo, medo: c.medo, segredo: c.segredo, voz: c.voz, falas_de_exemplo: (c.falas ?? []).join(" / "), aparencia: c.aparencia,
        poder: c.poder, jeito_de_lutar: c.luta, arco: c.arco, morte: c.morte,
      } }], "elenco");
      await linkEntries(pid, (Array.isArray(c.relacoes) ? c.relacoes : []).map((r: any) => ({ de: name, para: r.com, tipo: r.tipo })), ids);
      // marca o esqueleto: onde ele aparece e o que muda (volta para proposta para o autor aprovar de novo)
      const notes = [...(c.aparicoes ?? []).map((a: any) => ({ cap: Number(a.capitulo), cena: a.cena ? Number(a.cena) : null, txt: `Entra ${name}: ${a.papel ?? ""}`.trim(), papel: a.papel })),
        ...(c.mudancas ?? []).map((m: any) => ({ cap: Number(m.capitulo), cena: m.cena ? Number(m.cena) : null, txt: `Por causa de ${name}: ${m.mudanca ?? ""}`, papel: null }))];
      for (const n of notes) {
        const [ch] = await sql`SELECT id, notes, node_id FROM outline_chapters WHERE project_id = ${pid} AND number = ${n.cap}`;
        if (!ch || ch.node_id) continue;
        const sc = n.cena ? (await sql`SELECT id, brief FROM outline_scenes WHERE chapter_id = ${ch.id} AND number = ${n.cena}`)[0] : null;
        if (sc) {
          const br = normalizeBrief(sc.brief);
          br.ajustes = [...(br.ajustes ?? []), n.txt];
          if (n.papel && !(br.presentes ?? []).some((x) => fold(x.nome) === fold(name))) br.presentes = [...(br.presentes ?? []), { nome: name, quer: String(n.papel) }];
          await sql`UPDATE outline_scenes SET brief = ${sql.json(br as never)}, status = 'proposta', updated_at = now() WHERE id = ${sc.id}`;
          touched.push(`cap. ${n.cap}, cena ${n.cena}`);
        } else {
          await sql`UPDATE outline_chapters SET notes = ${[String(ch.notes ?? "").trim(), `- ${n.txt}`].filter(Boolean).join("\n")}, status = 'proposta', updated_at = now() WHERE id = ${ch.id}`;
          touched.push(`cap. ${n.cap}`);
        }
      }
      await sql`INSERT INTO bible_log (project_id, key, action, after, actor) VALUES (${pid}, ${`personagem.${sl}`}, 'elenco aceito', ${`${name}${touched.length ? ` — marcado em ${[...new Set(touched)].join("; ")}` : ""}`}, 'autor')`;
    }
    cands[Number(i)] = { ...c, estado: b.action === "aceitar" ? "aceito" : "dispensado", marcado: [...new Set(touched)] };
    await sql`UPDATE outline_jobs SET result = ${sql.json({ ...j.result, candidatos: cands } as never)}, updated_at = now() WHERE id = ${id}`;
    return { ok: true, touched: [...new Set(touched)] };
  });

  // ── escrever um capítulo roteirizado: abre o "Próximo capítulo" já com o plano tirado do roteiro
  app.post("/projects/:pid/outline/chapters/:id/write", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    const c = await chapterOf(pid, id);
    if (c.node_id) throw httpError(409, "Este capítulo já foi escrito.");
    const scenes = await sql`SELECT status, brief FROM outline_scenes WHERE chapter_id = ${id}`;
    if (!scenes.length) throw httpError(409, "Roteirize as cenas deste capítulo antes de escrever.");
    if (scenes.some((s) => s.status !== "decidido")) throw httpError(409, "Aprove o roteiro das cenas deste capítulo antes de escrever.");
    let [book] = await sql`SELECT id FROM books WHERE project_id = ${pid} ORDER BY position, created_at LIMIT 1`;
    if (!book) {
      [book] = await sql`INSERT INTO books (project_id, title, position) VALUES (${pid}, 'Livro 1', 0) RETURNING id`;
      await sql`UPDATE projects SET manuscript_initialized = true WHERE id = ${pid}`.catch(() => undefined);
    }
    // entra depois do último capítulo já escrito antes deste; senão no fim do livro
    const [prev] = await sql`SELECT node_id FROM outline_chapters WHERE project_id = ${pid} AND number < ${c.number} AND node_id IS NOT NULL ORDER BY number DESC LIMIT 1`;
    const [pov] = c.pov ? await sql`SELECT id FROM entries WHERE project_id = ${pid} AND type = 'character' AND (lower(title) = lower(${c.pov}) OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE lower(a) = lower(${c.pov}))) LIMIT 1` : [];
    const words = scenes.reduce((s, x) => s + (Number(x.brief?.palavras) || 0), 0) || Number(c.target_words) || 3000;
    const job = await startChapterJob(pid, req.user.sub, {
      bookId: book.id as string, afterNodeId: (prev?.node_id as string) ?? null, title: String(c.title),
      goal: `${c.summary}${c.change_end ? `\nNo fim do capítulo: ${c.change_end}` : ""}`.slice(0, 4000).padEnd(10, "."),
      words: Math.max(300, Math.min(12000, words)), povEntryId: (pov?.id as string) ?? null, notes: [c.notes && String(c.notes), chapterFormText({ zoom: c.zoom, tension: c.tension }) && `Forma do capítulo: ${chapterFormText({ zoom: c.zoom, tension: c.tension })}. Ajuste o ritmo, a quantidade de detalhe e a tensão da prosa a isso.`].filter(Boolean).join("\n\n").slice(0, 4000) || undefined,
      reviewers: [...DEFAULT_REVIEWERS], outlineChapterId: id,
    }, (e) => req.log.error({ err: e }, "plan_failed"));
    await sql`UPDATE outline_chapters SET job_id = ${job.id}, updated_at = now() WHERE id = ${id}`;
    return { job };
  });
}
