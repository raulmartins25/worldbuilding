// Fundação do livro (criar do zero): entrevista guiada por etapas → fichas, Guia de Estilo, storyline, esqueleto e consultoria.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError, requireProject } from "../lib/guard";
import { agentConfig, runAgent, type AgentConfig } from "../lib/agentRunner";
import { MODELS } from "../lib/agents";
import {
  STAGES, STAGE_ORDER, STAGE_TITLES, STRUCTURES, STRUCTURE_BY_KEY, CHAR_ROLES, stageQuestions, type FQuestion,
} from "../lib/foundationCatalog";
import {
  digest, optionsMessages, commentMessages, followupMessages, recommendMessages, buildMessages, outlineMessages, consultantMessages,
  namesMessages, nameClashes, type FAnswer,
} from "../lib/foundation";

type Depth = "rapido" | "completo";
interface FRow { id: string; project_id: string; user_id: string | null; depth: Record<string, Depth>; extra_cast: string[]; structure: string | null; data: Record<string, any>; }

const ENTRY_TYPES = new Set(["character", "location", "region", "faction", "item", "magic_system", "species", "creature", "deity", "religion", "event", "lore", "language", "note"]);
const STALE_MIN = 15;

function parseJson<T>(raw: string): T {
  let t = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  try { return JSON.parse(t) as T; } catch { throw httpError(502, "A IA não respondeu no formato esperado. Tente de novo."); }
}

/** Chama o agente e garante JSON válido: se a resposta vier cortada (limite de tokens) ou fora do formato,
 *  tenta de novo uma vez, com mais espaço e pedindo concisão. O custo devolvido soma as duas chamadas. */
type AgentMsgs = Parameters<typeof runAgent>[1];
type AgentMeta = Parameters<typeof runAgent>[2];
async function runJsonAgent(cfg: AgentConfig, msgs: AgentMsgs, meta: AgentMeta) {
  const first = await runAgent(cfg, msgs, meta);
  try { parseJson(first.text); return first; } catch { /* tenta de novo abaixo */ }
  const max = meta.maxTokens ?? 4000;
  const cut = (first.tokensOut ?? 0) >= max * 0.95;
  const [sys, ...rest] = msgs;
  const again = [{ ...sys, content: `${sys.content}\n\nIMPORTANTE: a resposta anterior ${cut ? "ficou longa demais e foi cortada" : "não veio em JSON válido"}. Seja mais conciso e devolva SOMENTE o JSON completo e válido, sem texto antes ou depois.` }, ...rest] as AgentMsgs;
  const second = await runAgent(cfg, again, { ...meta, action: `${meta.action}_retry`, maxTokens: cut ? Math.min(max * 2, 32000) : max });
  return { ...second, costUsd: (first.costUsd ?? 0) + (second.costUsd ?? 0) };
}

async function loadF(userId: string, pid: string): Promise<FRow> {
  await requireProject(userId, pid);
  const [f] = await sql`SELECT id, project_id, user_id, depth, extra_cast, structure, data FROM foundations WHERE project_id = ${pid}`;
  if (!f) throw httpError(404, "Este mundo não tem Fundação.");
  return f as unknown as FRow;
}
async function answersOf(fid: string): Promise<(FAnswer & { why: string | null; kind: string; options: string[]; source: string | null; position: number; recommended: { text: string; motivo: string } | null; ai_comment: unknown })[]> {
  return (await sql`SELECT stage, qkey, question, why, kind, options, choice, source, status, position, recommended, ai_comment FROM foundation_answers WHERE foundation_id = ${fid} ORDER BY stage, position, created_at`) as never;
}
const depthOf = (f: FRow, stage: string): Depth => (f.depth?.[stage] === "completo" ? "completo" : "rapido");

/** Perguntas da etapa (catálogo + aprofundamentos gerados), com a resposta de cada uma. */
async function stageView(f: FRow, stage: string, all?: Awaited<ReturnType<typeof answersOf>>) {
  const answers = (all ?? (await answersOf(f.id))).filter((a) => a.stage === stage);
  const byKey = new Map(answers.map((a) => [a.qkey, a]));
  const core = stageQuestions(stage, depthOf(f, stage), f.extra_cast ?? [], f.structure);
  const coreKeys = new Set(core.map((q) => q.key));
  const list = core.map((q) => ({ ...q, kind: "core", answer: byKey.get(q.key) ?? null }));
  // respostas de perguntas que saíram do modo atual (ex.: voltou para rápido) continuam visíveis
  for (const a of answers) {
    if (coreKeys.has(a.qkey)) continue;
    if (a.kind === "followup" || a.status === "answered") list.push({ key: a.qkey, q: a.question, why: a.why ?? "", quick: false, type: "choice", kind: a.kind, answer: a });
  }
  return list;
}

function findQuestion(f: FRow, stage: string, qkey: string): FQuestion | null {
  return stageQuestions(stage, "completo", f.extra_cast ?? [], f.structure).find((q) => q.key === qkey) ?? null;
}

async function setData(fid: string, key: string, value: unknown) {
  await sql`UPDATE foundations SET data = data || jsonb_build_object(${key}::text, ${sql.json(value as never)}::jsonb), updated_at = now() WHERE id = ${fid}`;
}
async function setBuild(fid: string, stage: string, value: unknown) {
  await sql`UPDATE foundations SET data = data || jsonb_build_object('builds', coalesce(data->'builds', '{}'::jsonb) || jsonb_build_object(${stage}::text, ${sql.json(value as never)}::jsonb)), updated_at = now() WHERE id = ${fid}`;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Põe/atualiza um bloco gerado pela Fundação dentro do Guia de Estilo, sem mexer no resto. */
function putBlock(guide: string, label: string, body: string) {
  const start = `### ${label} (gerado pela Fundação)`, end = `### fim: ${label}`;
  const block = `${start}\n${body.trim()}\n${end}`;
  const re = new RegExp(`${esc(start)}[\\s\\S]*?${esc(end)}`);
  return re.test(guide) ? guide.replace(re, block) : `${guide.trim() ? `${guide.trim()}\n\n` : ""}${block}`;
}

interface Ficha { tipo?: string; titulo?: string; resumo?: string; detalhes?: Record<string, unknown>; apelidos?: string[]; }
/** Cria ou atualiza fichas (pelo título) e as põe no quadro; devolve título → id. */
async function upsertEntries(pid: string, owner: string, fichas: Ficha[], origem: string) {
  const ids = new Map<string, string>();
  await sql.begin(async (tx) => {
    let [board] = await tx`SELECT id FROM boards WHERE project_id = ${pid} ORDER BY created_at LIMIT 1`;
    if (!board) [board] = await tx`INSERT INTO boards (project_id, name) VALUES (${pid}, 'Main') RETURNING id`;
    let [{ n }] = await tx`SELECT count(*)::int AS n FROM board_nodes WHERE board_id = ${board.id}`;
    for (const f of fichas) {
      const title = String(f.titulo ?? "").trim().slice(0, 200);
      if (!title) continue;
      const type = ENTRY_TYPES.has(String(f.tipo)) ? String(f.tipo) : "lore";
      const det = Object.fromEntries(Object.entries(f.detalhes ?? {}).filter(([, v]) => v != null && String(v).trim()).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
      const body = { type: "doc", content: [
        ...(f.resumo ? [{ type: "paragraph", content: [{ type: "text", text: f.resumo }] }] : []),
        ...Object.entries(det).map(([k, v]) => ({ type: "paragraph", content: [{ type: "text", text: `${k.replace(/_/g, " ")}: `, marks: [{ type: "bold" }] }, { type: "text", text: v }] })),
      ] };
      const aliases = (f.apelidos ?? []).map((a) => String(a).trim()).filter((a) => a && a.toLowerCase() !== title.toLowerCase()).slice(0, 10);
      const [ex] = await tx`SELECT id, aliases FROM entries WHERE project_id = ${pid} AND lower(title) = lower(${title}) LIMIT 1`;
      if (ex) {
        const merged = [...new Set([...(ex.aliases as string[] ?? []), ...aliases])];
        await tx`UPDATE entries SET summary = ${f.resumo ?? null}, body = ${tx.json(body as never)}, aliases = ${merged},
          metadata = metadata || ${tx.json({ ...det, origem } as never)}, updated_at = now() WHERE id = ${ex.id}`;
        ids.set(title.toLowerCase(), ex.id as string);
      } else {
        const [e] = await tx`INSERT INTO entries (user_id, project_id, type, title, summary, body, status, aliases, metadata)
          VALUES (${owner}, ${pid}, ${type}, ${title}, ${f.resumo ?? null}, ${tx.json(body as never)}, 'draft', ${aliases}, ${tx.json({ ...det, origem } as never)})
          RETURNING id`;
        await tx`INSERT INTO board_nodes (project_id, board_id, entry_id, kind, x, y) VALUES (${pid}, ${board.id}, ${e.id}, 'card', ${60 + (n % 5) * 220}, ${60 + Math.floor(n / 5) * 130})`;
        n++;
        ids.set(title.toLowerCase(), e.id as string);
      }
    }
  });
  return ids;
}

async function linkEntries(pid: string, rels: { de?: string; para?: string; tipo?: string }[], known: Map<string, string>) {
  let count = 0;
  const idOf = async (name?: string) => {
    if (!name) return null;
    const k = name.trim().toLowerCase();
    if (known.has(k)) return known.get(k)!;
    const [e] = await sql`SELECT id FROM entries WHERE project_id = ${pid} AND (lower(title) = ${k} OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE lower(a) = ${k})) LIMIT 1`;
    return (e?.id as string) ?? null;
  };
  for (const r of rels.slice(0, 80)) {
    const a = await idOf(r.de), b = await idOf(r.para);
    const type = String(r.tipo ?? "").trim().slice(0, 40) || "ligado_a";
    if (!a || !b || a === b) continue;
    const [dup] = await sql`SELECT 1 FROM relationships WHERE project_id = ${pid} AND source_id = ${a} AND target_id = ${b} AND type = ${type}`;
    if (dup) continue;
    if (type === "contem") { await sql`INSERT INTO memberships (project_id, container_id, member_id) VALUES (${pid}, ${a}, ${b}) ON CONFLICT DO NOTHING`; }
    else await sql`INSERT INTO relationships (project_id, source_id, target_id, type) VALUES (${pid}, ${a}, ${b}, ${type})`;
    const nodes = await sql`SELECT id, entry_id, board_id FROM board_nodes WHERE project_id = ${pid} AND entry_id IN (${a}, ${b})`;
    const na = nodes.find((x) => x.entry_id === a), nb = nodes.find((x) => x.entry_id === b);
    if (na && nb && na.board_id === nb.board_id) await sql`INSERT INTO board_edges (project_id, board_id, source_node_id, target_node_id, label) VALUES (${pid}, ${na.board_id}, ${na.id}, ${nb.id}, ${type})`;
    count++;
  }
  return count;
}

// ───────────────────────── tarefas em segundo plano ─────────────────────────

const BUILD_SCOPE: Record<string, string[] | undefined> = {
  semente: ["semente", "premissa"], premissa: ["semente", "premissa"], mundo: ["semente", "premissa", "mundo"],
  linguistica: ["semente", "premissa", "mundo", "linguistica"], personagens: ["semente", "premissa", "mundo", "personagens"], storyline: undefined,
};

async function runBuild(f: FRow, stage: string, userId: string) {
  try {
    const answers = await answersOf(f.id);
    const dg = digest(answers, { only: BUILD_SCOPE[stage] });
    const cfg = await agentConfig(f.project_id, "architect");
    const r = await runJsonAgent(cfg, buildMessages(cfg, stage, dg), { projectId: f.project_id, userId, action: `foundation_build_${stage}`, maxTokens: 14000 });
    const out = parseJson<{ guia_estilo?: string; guia_nomes?: string; fichas?: Ficha[]; relacoes?: { de?: string; para?: string; tipo?: string }[]; storyline?: string; momentos?: { chave?: string; resumo?: string }[] }>(r.text);
    const [proj] = await sql`SELECT user_id, style_guide FROM projects WHERE id = ${f.project_id}`;
    const ids = await upsertEntries(f.project_id, proj.user_id as string, out.fichas ?? [], `Fundação — ${STAGE_TITLES[stage]}`);
    const links = await linkEntries(f.project_id, out.relacoes ?? [], ids);
    let guide = String(proj.style_guide ?? "");
    if (out.guia_estilo?.trim()) guide = putBlock(guide, "Premissa e estilo", out.guia_estilo);
    if (out.guia_nomes?.trim()) guide = putBlock(guide, "Nomenclatura e fala", out.guia_nomes);
    if (guide !== String(proj.style_guide ?? "")) await sql`UPDATE projects SET style_guide = ${guide} WHERE id = ${f.project_id}`;
    if (stage === "storyline") { await setData(f.id, "storyline", out.storyline ?? ""); await setData(f.id, "momentos", out.momentos ?? []); }
    await setBuild(f.id, stage, { status: "done", at: new Date().toISOString(), fichas: ids.size, relacoes: links, model: r.model, costUsd: r.costUsd, guide: !!(out.guia_estilo || out.guia_nomes) });
  } catch (e) {
    await setBuild(f.id, stage, { status: "failed", error: ((e as Error).message ?? "erro").slice(0, 400) });
  }
}

async function runOutline(f: FRow, chapters: number, userId: string) {
  try {
    const answers = await answersOf(f.id);
    const cfg = await agentConfig(f.project_id, "outliner");
    const structure = f.structure ? STRUCTURE_BY_KEY.get(f.structure) : undefined;
    const r = await runJsonAgent(cfg, outlineMessages(cfg, digest(answers, { max: 40000 }), structure, String(f.data?.storyline ?? ""), chapters),
      { projectId: f.project_id, userId, action: "foundation_outline", maxTokens: Math.min(32000, 1500 + chapters * 450) });
    const out = parseJson<{ capitulos?: unknown[] }>(r.text);
    const caps = (out.capitulos ?? []).filter(Boolean).slice(0, 120).map((c: any, i: number) => ({
      numero: i + 1, titulo: String(c.titulo ?? `Capítulo ${i + 1}`).slice(0, 160), resumo: String(c.resumo ?? "").slice(0, 2000),
      pov: String(c.pov ?? "").slice(0, 120), momento: String(c.momento ?? "").slice(0, 160), objetivo: String(c.objetivo ?? "").slice(0, 800), virada: String(c.virada ?? "").slice(0, 800),
    }));
    if (!caps.length) throw new Error("o esqueleto veio vazio");
    await setData(f.id, "outline", caps);
    await setData(f.id, "outlineJob", { status: "done", at: new Date().toISOString(), model: r.model, costUsd: r.costUsd });
  } catch (e) { await setData(f.id, "outlineJob", { status: "failed", error: ((e as Error).message ?? "erro").slice(0, 400) }); }
}

async function runReview(f: FRow, userId: string) {
  try {
    const answers = await answersOf(f.id);
    const cfg = await agentConfig(f.project_id, "consultant");
    const outline = (f.data?.outline as any[] ?? []).map((c) => `${c.numero}. ${c.titulo} [${c.pov}] — ${c.resumo}`).join("\n");
    const names = (await sql`SELECT title FROM entries WHERE project_id = ${f.project_id} AND type = 'character'`).map((r) => String(r.title));
    const answered = answers.filter((a) => a.qkey.endsWith(".nome") && a.status === "answered" && a.choice).map((a) => a.choice!.split(/\s+—\s+/)[0].trim());
    const clashes = nameClashes([...names, ...answered]);
    const extra = clashes.length ? `\n\n## Nomes parecidos detectados pelo programa\n${clashes.map((c) => `- ${c.a} × ${c.b} (${c.motivo})`).join("\n")}` : "";
    const r = await runJsonAgent(cfg, consultantMessages(cfg, digest(answers, { max: 40000 }) + extra, outline), { projectId: f.project_id, userId, action: "foundation_review", maxTokens: 12000 });
    const out = parseJson<{ pendencias?: unknown[] }>(r.text);
    const items = (out.pendencias ?? []).slice(0, 20).map((p: any) => ({
      etapa: STAGE_ORDER.includes(p.etapa) ? p.etapa : "premissa", gravidade: ["alta", "media", "baixa"].includes(p.gravidade) ? p.gravidade : "media",
      problema: String(p.problema ?? "").slice(0, 1200), sugestao: String(p.sugestao ?? "").slice(0, 1200), resolvida: false,
    })).filter((p) => p.problema);
    await setData(f.id, "review", { status: "done", at: new Date().toISOString(), items, model: r.model, costUsd: r.costUsd });
  } catch (e) { await setData(f.id, "review", { status: "failed", error: ((e as Error).message ?? "erro").slice(0, 400) }); }
}

async function expireStale(f: FRow) {
  const d = f.data ?? {};
  const old = (x: any) => x?.status === "running" && x?.startedAt && Date.now() - Date.parse(x.startedAt) > STALE_MIN * 60000;
  for (const [stage, b] of Object.entries(d.builds ?? {})) if (old(b)) await setBuild(f.id, stage, { status: "failed", error: "interrompido (o servidor reiniciou)" });
  if (old(d.outlineJob)) await setData(f.id, "outlineJob", { status: "failed", error: "interrompido" });
  if (old(d.review)) await setData(f.id, "review", { status: "failed", error: "interrompido" });
}

// ───────────────────────── rotas ─────────────────────────

export async function foundationRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  // cria a Fundação — só em mundo novo (sem fichas e sem capítulos)
  app.post("/projects/:pid/foundation", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const [{ e }] = await sql`SELECT count(*)::int AS e FROM entries WHERE project_id = ${pid}`;
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM manuscript_nodes WHERE project_id = ${pid}`;
    const [ex] = await sql`SELECT id FROM foundations WHERE project_id = ${pid}`;
    if (ex) return { ok: true, id: ex.id };
    if (e > 0 || n > 0) throw httpError(409, "A Fundação é só para mundos novos (este já tem fichas ou capítulos).");
    const [f] = await sql`INSERT INTO foundations (project_id, user_id) VALUES (${pid}, ${req.user.sub}) RETURNING id`;
    return { ok: true, id: f.id };
  });

  app.get("/projects/:pid/foundation", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const [row] = await sql`SELECT id FROM foundations WHERE project_id = ${pid}`;
    if (!row) return { foundation: null };
    let f = await loadF(req.user.sub, pid);
    await expireStale(f);
    f = await loadF(req.user.sub, pid);
    const all = await answersOf(f.id);
    const stages = [];
    for (const key of STAGE_ORDER) {
      const st = STAGES.find((s) => s.key === key);
      let total = 0, answered = 0, later = 0;
      if (st) {
        const v = await stageView(f, key, all);
        const core = v.filter((q) => q.kind === "core");
        total = core.length; answered = core.filter((q) => q.answer?.status === "answered").length; later = v.filter((q) => q.answer?.status === "later").length;
      }
      stages.push({ key, title: STAGE_TITLES[key], intro: st?.intro ?? "", depth: depthOf(f, key), total, answered, later, build: f.data?.builds?.[key] ?? null });
    }
    const names = (await sql`SELECT title FROM entries WHERE project_id = ${pid} AND type = 'character'`).map((r) => String(r.title));
    const pendingNames = all.filter((a) => a.qkey.endsWith(".nome") && a.status === "answered" && a.choice).map((a) => a.choice!.split(/\s+—\s+|\s+-\s+/)[0].trim());
    return {
      foundation: { id: f.id, depth: f.depth, extraCast: f.extra_cast, structure: f.structure, data: f.data },
      stages, roles: CHAR_ROLES,
      structures: STRUCTURES.map((s) => ({ key: s.key, name: s.name, summary: s.summary, bestFor: s.bestFor, beats: s.beats })),
      nameClashes: nameClashes([...names, ...pendingNames]),
    };
  });

  app.get("/projects/:pid/foundation/stage/:stage", async (req) => {
    const { pid, stage } = req.params as { pid: string; stage: string };
    const f = await loadF(req.user.sub, pid);
    return { questions: await stageView(f, stage) };
  });

  app.put("/projects/:pid/foundation/settings", async (req) => {
    const { pid } = req.params as { pid: string };
    const f = await loadF(req.user.sub, pid);
    const b = z.object({
      stage: z.string().optional(), depth: z.enum(["rapido", "completo"]).optional(),
      structure: z.string().nullable().optional(), addCast: z.string().trim().min(2).max(80).optional(), removeCast: z.number().int().min(0).optional(),
    }).parse(req.body);
    if (b.stage && b.depth) await sql`UPDATE foundations SET depth = depth || jsonb_build_object(${b.stage}::text, ${b.depth}::text), updated_at = now() WHERE id = ${f.id}`;
    if (b.structure !== undefined) {
      if (b.structure && !STRUCTURE_BY_KEY.has(b.structure)) throw httpError(400, "Estrutura desconhecida.");
      await sql`UPDATE foundations SET structure = ${b.structure}, updated_at = now() WHERE id = ${f.id}`;
    }
    if (b.addCast) await sql`UPDATE foundations SET extra_cast = extra_cast || ${sql.json([b.addCast] as never)}::jsonb, updated_at = now() WHERE id = ${f.id}`;
    if (b.removeCast !== undefined) {
      const cast = [...(f.extra_cast ?? [])]; cast.splice(b.removeCast, 1);
      await sql`UPDATE foundations SET extra_cast = ${sql.json(cast as never)}, updated_at = now() WHERE id = ${f.id}`;
    }
    return { ok: true };
  });

  // opções de uma pergunta (Entrevistador): normais, outras (sem repetir), misturar duas, ou surpresa
  app.post("/projects/:pid/foundation/options", async (req) => {
    const { pid } = req.params as { pid: string };
    const f = await loadF(req.user.sub, pid);
    const b = z.object({
      stage: z.string(), qkey: z.string(), exclude: z.array(z.string().max(600)).max(40).default([]),
      mix: z.tuple([z.string().max(600), z.string().max(600)]).optional(), surprise: z.boolean().optional(),
    }).parse(req.body);
    let q: (FQuestion & { why?: string }) | null = findQuestion(f, b.stage, b.qkey);
    const [row] = await sql`SELECT question, why, kind, options FROM foundation_answers WHERE foundation_id = ${f.id} AND stage = ${b.stage} AND qkey = ${b.qkey}`;
    if (!q && row) q = { key: b.qkey, q: row.question as string, why: (row.why as string) ?? "", type: "choice" };
    if (!q) throw httpError(404, "Pergunta não encontrada.");
    if (q.type === "text") throw httpError(400, "Esta pergunta é de resposta livre.");
    const all = await answersOf(f.id);
    const ling = all.filter((a) => a.stage === "linguistica" && a.status === "answered").map((a) => `- ${a.question} → ${a.choice}`).join("\n");
    const taken = (await sql`SELECT title FROM entries WHERE project_id = ${pid} AND type = 'character'`).map((r) => String(r.title));
    const usedNames = all.filter((a) => a.qkey.endsWith(".nome") && a.choice).map((a) => a.choice!.split(/\s+—\s+/)[0]);
    const dg = digest(all) + (q.type === "names" ? `\n\nNomes já usados: ${[...taken, ...usedNames].join(", ") || "(nenhum)"}` : "");
    const cfg = await agentConfig(pid, "interviewer");
    const r = await runJsonAgent(cfg, optionsMessages(cfg, dg, STAGE_TITLES[b.stage] ?? b.stage, q, { exclude: b.exclude, mix: b.mix, surprise: b.surprise, linguistics: ling }),
      { projectId: pid, userId: req.user.sub, action: "foundation_options", maxTokens: 4000 });
    const parsed = parseJson<{ options?: unknown[]; recomendada?: unknown; motivo?: unknown }>(r.text);
    const opts = (parsed.options ?? []).map((o) => String(o).trim()).filter(Boolean).slice(0, 6);
    if (!opts.length) throw httpError(502, "A IA não trouxe opções. Tente de novo.");
    const ri = Number(parsed.recomendada);
    const recommended = Number.isInteger(ri) && ri >= 1 && ri <= opts.length ? { text: opts[ri - 1], motivo: String(parsed.motivo ?? "").trim().slice(0, 500) } : null;
    const shown = [...new Set([...((row?.options as string[]) ?? []), ...opts])].slice(-60);
    await sql`
      INSERT INTO foundation_answers (foundation_id, stage, qkey, question, why, kind, options, recommended, status, position)
      VALUES (${f.id}, ${b.stage}, ${b.qkey}, ${q.q}, ${q.why ?? null}, ${row?.kind ?? "core"}, ${sql.json(shown as never)}, ${recommended ? sql.json(recommended as never) : null}, 'pending', 0)
      ON CONFLICT (foundation_id, stage, qkey) DO UPDATE SET options = EXCLUDED.options, recommended = EXCLUDED.recommended, updated_at = now()`;
    return { options: opts, recommended, model: r.model, modelLabel: MODELS[r.model]?.label ?? r.model, costUsd: r.costUsd };
  });

  // comentário da IA em cima da resposta do autor (+ uma versão melhorada opcional)
  app.post("/projects/:pid/foundation/comment", async (req) => {
    const { pid } = req.params as { pid: string };
    const f = await loadF(req.user.sub, pid);
    const b = z.object({ stage: z.string(), qkey: z.string(), draft: z.string().trim().min(2).max(12000) }).parse(req.body);
    let q: (FQuestion & { why?: string }) | null = findQuestion(f, b.stage, b.qkey);
    const [row] = await sql`SELECT question, why, kind FROM foundation_answers WHERE foundation_id = ${f.id} AND stage = ${b.stage} AND qkey = ${b.qkey}`;
    if (!q && row) q = { key: b.qkey, q: row.question as string, why: (row.why as string) ?? "", type: "choice" };
    if (!q) throw httpError(404, "Pergunta não encontrada.");
    const all = (await answersOf(f.id)).filter((a) => !(a.stage === b.stage && a.qkey === b.qkey));
    const cfg = await agentConfig(pid, "interviewer");
    const r = await runJsonAgent(cfg, commentMessages(cfg, digest(all), STAGE_TITLES[b.stage] ?? b.stage, q, b.draft),
      { projectId: pid, userId: req.user.sub, action: "foundation_comment", maxTokens: 4000 });
    const out = parseJson<{ combina?: string; comentario?: string; alertas?: unknown[]; versao_sugerida?: string }>(r.text);
    if (!out.comentario) throw httpError(502, "A IA não trouxe um comentário. Tente de novo.");
    const comment = {
      draft: b.draft, at: new Date().toISOString(),
      combina: ["alta", "media", "baixa"].includes(String(out.combina)) ? String(out.combina) : "media",
      comentario: String(out.comentario).slice(0, 2000),
      alertas: (out.alertas ?? []).map((a) => String(a).trim()).filter(Boolean).slice(0, 6),
      versao_sugerida: String(out.versao_sugerida ?? "").trim().slice(0, 4000),
    };
    await sql`
      INSERT INTO foundation_answers (foundation_id, stage, qkey, question, why, kind, ai_comment, status, position)
      VALUES (${f.id}, ${b.stage}, ${b.qkey}, ${q.q}, ${q.why ?? null}, ${row?.kind ?? "core"}, ${sql.json(comment as never)}, 'pending', 0)
      ON CONFLICT (foundation_id, stage, qkey) DO UPDATE SET ai_comment = EXCLUDED.ai_comment, updated_at = now()`;
    return { comment, costUsd: r.costUsd };
  });

  app.put("/projects/:pid/foundation/answer", async (req) => {
    const { pid } = req.params as { pid: string };
    const f = await loadF(req.user.sub, pid);
    const b = z.object({
      stage: z.string(), qkey: z.string(), choice: z.string().max(12000).nullable().optional(),
      source: z.enum(["option", "mix", "surprise", "text", "dictation", "ai_edit"]).optional(), status: z.enum(["answered", "later", "pending"]).default("answered"),
    }).parse(req.body);
    const q = findQuestion(f, b.stage, b.qkey);
    const [row] = await sql`SELECT question, why, kind FROM foundation_answers WHERE foundation_id = ${f.id} AND stage = ${b.stage} AND qkey = ${b.qkey}`;
    if (!q && !row) throw httpError(404, "Pergunta não encontrada.");
    if (b.status === "answered" && !b.choice?.trim()) throw httpError(400, "Escolha uma opção ou escreva a resposta.");
    const pos = q ? stageQuestions(b.stage, "completo", f.extra_cast ?? [], f.structure).findIndex((x) => x.key === b.qkey) : 900;
    await sql`
      INSERT INTO foundation_answers (foundation_id, stage, qkey, question, why, kind, choice, source, status, position)
      VALUES (${f.id}, ${b.stage}, ${b.qkey}, ${q?.q ?? row.question}, ${q?.why ?? row?.why ?? null}, ${row?.kind ?? "core"}, ${b.choice?.trim() ?? null}, ${b.source ?? null}, ${b.status}, ${pos})
      ON CONFLICT (foundation_id, stage, qkey) DO UPDATE SET choice = EXCLUDED.choice, source = EXCLUDED.source, status = EXCLUDED.status, updated_at = now()`;
    // a resposta mudou depois de gerar as fichas: avisa que dá para atualizar
    if (f.data?.builds?.[b.stage]?.status === "done") await setBuild(f.id, b.stage, { ...f.data.builds[b.stage], stale: true });
    return { ok: true };
  });

  // perguntas de aprofundamento (até o limite do modo)
  app.post("/projects/:pid/foundation/followups", async (req) => {
    const { pid } = req.params as { pid: string };
    const f = await loadF(req.user.sub, pid);
    const { stage } = z.object({ stage: z.string() }).parse(req.body);
    const st = STAGES.find((s) => s.key === stage);
    if (!st) throw httpError(400, "Esta etapa não tem aprofundamento.");
    const all = await answersOf(f.id);
    const mine = all.filter((a) => a.stage === stage);
    const used = mine.filter((a) => a.kind === "followup").length;
    const limit = st.followups[depthOf(f, stage)];
    const left = limit - used;
    if (left <= 0) throw httpError(409, depthOf(f, stage) === "rapido" ? "Chegou ao limite de aprofundamento do modo rápido. Mude a etapa para o modo completo para ir mais fundo." : "Chegou ao limite de perguntas extras desta etapa.");
    if (!mine.some((a) => a.status === "answered")) throw httpError(400, "Responda algumas perguntas da etapa antes de aprofundar.");
    const cfg = await agentConfig(pid, "interviewer");
    const asked = stageQuestions(stage, "completo", f.extra_cast ?? [], f.structure).map((q) => q.q).concat(mine.map((a) => a.question));
    const r = await runJsonAgent(cfg, followupMessages(cfg, digest(all), STAGE_TITLES[stage], asked, Math.min(3, left)),
      { projectId: pid, userId: req.user.sub, action: "foundation_followups", maxTokens: 3000 });
    const list = (parseJson<{ perguntas?: { pergunta?: string; por_que?: string }[] }>(r.text).perguntas ?? []).filter((p) => p?.pergunta).slice(0, Math.min(3, left));
    for (const [i, p] of list.entries()) {
      await sql`INSERT INTO foundation_answers (foundation_id, stage, qkey, question, why, kind, status, position)
        VALUES (${f.id}, ${stage}, ${`extra.${Date.now()}.${i}`}, ${String(p.pergunta).slice(0, 600)}, ${String(p.por_que ?? "").slice(0, 400)}, 'followup', 'pending', ${1000 + used + i})`;
    }
    return { added: list.length, left: left - list.length };
  });

  app.post("/projects/:pid/foundation/recommend", async (req) => {
    const { pid } = req.params as { pid: string };
    const f = await loadF(req.user.sub, pid);
    const cfg = await agentConfig(pid, "interviewer");
    const r = await runJsonAgent(cfg, recommendMessages(cfg, digest(await answersOf(f.id), { only: ["semente", "premissa", "personagens"] }), STRUCTURES),
      { projectId: pid, userId: req.user.sub, action: "foundation_recommend", maxTokens: 1500 });
    const out = parseJson<{ estrutura?: string; motivo?: string }>(r.text);
    const rec = { key: STRUCTURE_BY_KEY.has(String(out.estrutura)) ? out.estrutura : "three_act", motivo: String(out.motivo ?? "").slice(0, 600) };
    await setData(f.id, "recommendation", rec);
    return rec;
  });

  // Arquiteto: transforma a etapa em fichas / Guia de Estilo / storyline (em segundo plano)
  app.post("/projects/:pid/foundation/build", async (req) => {
    const { pid } = req.params as { pid: string };
    const f = await loadF(req.user.sub, pid);
    const { stage } = z.object({ stage: z.enum(["semente", "premissa", "mundo", "linguistica", "personagens", "storyline"]) }).parse(req.body);
    if (f.data?.builds?.[stage]?.status === "running") throw httpError(409, "Já está gerando esta etapa.");
    const all = await answersOf(f.id);
    if (!all.some((a) => a.stage === stage && a.status === "answered")) throw httpError(400, "Responda pelo menos uma pergunta desta etapa antes de gerar.");
    if (stage === "storyline" && !f.structure) throw httpError(400, "Escolha a estrutura primeiro.");
    await setBuild(f.id, stage, { status: "running", startedAt: new Date().toISOString() });
    void runBuild(f, stage, req.user.sub).catch((e) => req.log.error({ err: e }, "foundation_build_failed"));
    return { ok: true };
  });

  app.post("/projects/:pid/foundation/outline", async (req) => {
    const { pid } = req.params as { pid: string };
    const f = await loadF(req.user.sub, pid);
    const { chapters } = z.object({ chapters: z.number().int().min(3).max(80) }).parse(req.body);
    if (f.data?.outlineJob?.status === "running") throw httpError(409, "O esqueleto já está sendo montado.");
    await setData(f.id, "outlineJob", { status: "running", startedAt: new Date().toISOString(), chapters });
    void runOutline(f, chapters, req.user.sub).catch((e) => req.log.error({ err: e }, "foundation_outline_failed"));
    return { ok: true };
  });

  app.put("/projects/:pid/foundation/outline", async (req) => {
    const { pid } = req.params as { pid: string };
    const f = await loadF(req.user.sub, pid);
    const { outline } = z.object({ outline: z.array(z.object({
      titulo: z.string().max(160), resumo: z.string().max(2000).default(""), pov: z.string().max(120).default(""),
      momento: z.string().max(160).default(""), objetivo: z.string().max(800).default(""), virada: z.string().max(800).default(""),
    })).min(1).max(120) }).parse(req.body);
    await setData(f.id, "outline", outline.map((c, i) => ({ numero: i + 1, ...c })));
    return { ok: true };
  });

  // cria os capítulos no Manuscrito a partir do esqueleto
  app.post("/projects/:pid/foundation/outline/apply", async (req) => {
    const { pid } = req.params as { pid: string };
    const f = await loadF(req.user.sub, pid);
    const caps = (f.data?.outline as { numero: number; titulo: string; resumo: string; pov: string; momento: string; objetivo: string; virada: string }[]) ?? [];
    if (!caps.length) throw httpError(400, "Monte o esqueleto primeiro.");
    if (f.data?.outlineApplied) throw httpError(409, "Os capítulos já foram criados no Manuscrito.");
    const created = await sql.begin(async (tx) => {
      let [book] = await tx`SELECT id FROM books WHERE project_id = ${pid} ORDER BY position LIMIT 1`;
      if (!book) [book] = await tx`INSERT INTO books (project_id, title, position) VALUES (${pid}, 'Livro 1', 0) RETURNING id`;
      const [{ next }] = await tx`SELECT coalesce(max(position) + 1, 0)::int AS next FROM manuscript_nodes WHERE book_id = ${book.id} AND parent_id IS NULL`;
      let i = 0;
      for (const c of caps) {
        const pov = c.pov ? (await tx`SELECT id FROM entries WHERE project_id = ${pid} AND type = 'character'
          AND (lower(title) = lower(${c.pov}) OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE lower(a) = lower(${c.pov}))) LIMIT 1`)[0] : undefined;
        const notes = [c.momento && `Momento da estrutura: ${c.momento}`, c.objetivo && `Objetivo: ${c.objetivo}`, c.virada && `Virada: ${c.virada}`].filter(Boolean).join("\n");
        await tx`INSERT INTO manuscript_nodes (project_id, book_id, parent_id, kind, title, position, status, summary, notes, body, body_text, word_count, pov_entry_id)
          VALUES (${pid}, ${book.id}, null, 'chapter', ${`Capítulo ${c.numero} — ${c.titulo}`}, ${next + i}, 'idea', ${c.resumo || null}, ${notes || null},
                  ${tx.json({ type: "doc", content: [{ type: "paragraph" }] } as never)}, '', 0, ${(pov?.id as string) ?? null})`;
        i++;
      }
      await tx`UPDATE projects SET manuscript_initialized = true WHERE id = ${pid}`;
      return i;
    });
    await setData(f.id, "outlineApplied", { at: new Date().toISOString(), count: created });
    return { created };
  });

  app.post("/projects/:pid/foundation/review", async (req) => {
    const { pid } = req.params as { pid: string };
    const f = await loadF(req.user.sub, pid);
    if (f.data?.review?.status === "running") throw httpError(409, "O Consultor já está lendo.");
    await setData(f.id, "review", { status: "running", startedAt: new Date().toISOString() });
    void runReview(f, req.user.sub).catch((e) => req.log.error({ err: e }, "foundation_review_failed"));
    return { ok: true };
  });

  app.put("/projects/:pid/foundation/review/:i", async (req) => {
    const { pid, i } = req.params as { pid: string; i: string };
    const f = await loadF(req.user.sub, pid);
    const { resolvida } = z.object({ resolvida: z.boolean() }).parse(req.body);
    const rv = f.data?.review;
    if (!rv?.items?.[Number(i)]) throw httpError(404, "Pendência não encontrada.");
    rv.items[Number(i)].resolvida = resolvida;
    await setData(f.id, "review", rv);
    return { ok: true };
  });

  // gerador de nomes que segue a nomenclatura do mundo (e evita nomes parecidos com os já usados)
  app.post("/projects/:pid/foundation/names", async (req) => {
    const { pid } = req.params as { pid: string };
    const f = await loadF(req.user.sub, pid);
    const b = z.object({ kind: z.enum(["pessoas", "famílias ou sobrenomes", "lugares", "objetos e termos"]), culture: z.string().max(80).optional(), count: z.number().int().min(3).max(20).default(10) }).parse(req.body);
    const all = await answersOf(f.id);
    const rules = all.filter((a) => a.stage === "linguistica" && a.status === "answered").map((a) => `- ${a.question} → ${a.choice}`).join("\n");
    const taken = [
      ...(await sql`SELECT title FROM entries WHERE project_id = ${pid}`).map((r) => String(r.title)),
      ...all.filter((a) => a.qkey.endsWith(".nome") && a.choice).map((a) => a.choice!.split(/\s+—\s+/)[0]),
    ];
    const cfg = await agentConfig(pid, "interviewer");
    const r = await runJsonAgent(cfg, namesMessages(cfg, rules, b.kind, b.count, taken.slice(0, 200), b.culture), { projectId: pid, userId: req.user.sub, action: "foundation_names", maxTokens: 3500 });
    const list = (parseJson<{ nomes?: { nome?: string; nota?: string }[] }>(r.text).nomes ?? []).filter((n) => n?.nome).map((n) => ({ nome: String(n.nome).trim(), nota: String(n.nota ?? "").trim() }));
    const clashSet = new Set(nameClashes([...taken, ...list.map((n) => n.nome)]).flatMap((c) => [c.a, c.b]).filter((n) => !taken.includes(n)));
    return { names: list.map((n) => ({ ...n, parecido: clashSet.has(n.nome.split(/\s+/)[0]) })), costUsd: r.costUsd };
  });
}
