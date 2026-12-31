// Criação com o Condutor: a conversa (um turno por mensagem do autor), a bíblia com status, as ações do autor
// sobre cada item, a aprovação de fases e a geração das fichas e do Guia de Estilo pelo Guardião.
import { noOpenHandoff, providerFor } from "../lib/handoff";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError, requireProject } from "../lib/guard";
import { parseJson, runJsonAgent } from "../lib/jsonAgent";
import { PHASES, PHASE_BY_KEY, PHASE_ORDER, SECTIONS, phaseProgress } from "../lib/studioCatalog";
import { bibleDelta, bibleDigest, combatSamplesMessages, conductorMessages, materializeMessages, samplesMessages, summaryMessages, type BibleItem } from "../lib/studio";
import { namesMessages, nameClashes } from "../lib/names";
import { putBlock, upsertEntries, linkEntries, type Ficha } from "../lib/worldWriter";
import { JOB_LABEL, arcRow, arcText, chaptersText, startOutlineJob } from "../lib/outlineJobs";
import { STRUCTURES } from "../lib/structures";
import { startImpact } from "../lib/impact";
import { syncRuleFromBible } from "../lib/rules";
import { COMBAT_KEY, syncCombatFromBible } from "../lib/combat";
import { agentConfig, runAgent } from "../lib/agentRunner";

const LIVE = ["decidido", "proposta", "aberto"];
const HISTORY = 16;          // mensagens recentes que vão inteiras para o Condutor
const SUMMARIZE_AFTER = 28;  // acima disso, as antigas viram resumo
const SNAP_DELTA_MAX = 10000; // mudanças acumuladas na bíblia acima disso: tira um retrato novo
const BUSY_MIN = 4;
const STALE_MIN = 15;

interface StudioRow {
  id: string; project_id: string; user_id: string | null; phase: string; phases_done: string[]; mode: string;
  summary: string; summarized_until: string | null; busy_since: string | null; data: Record<string, any>;
}

async function loadStudio(userId: string, pid: string): Promise<StudioRow> {
  await requireProject(userId, pid);
  const [s] = await sql`SELECT * FROM studios WHERE project_id = ${pid}`;
  if (!s) throw httpError(404, "Este mundo não foi criado pelo Condutor.");
  return s as unknown as StudioRow;
}

const liveItems = async (pid: string) =>
  (await sql`SELECT id, key, section, title, body, status, priority, blocks, phase, updated_at FROM bible_items
    WHERE project_id = ${pid} AND status IN ('decidido','proposta','aberto') ORDER BY section, created_at`) as unknown as BibleItem[];

// ───────────── chaves, seções e fases ─────────────
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const normKey = (k: string) => fold(k).trim().replace(/\s+/g, "_").replace(/[^a-z0-9._-]/g, "").replace(/\.{2,}/g, ".").replace(/^\.|\.$/g, "").slice(0, 120);
const PREFIX_SECTION: Record<string, string> = {
  intencao: "intencao", nucleo: "premissa", premissa: "premissa", trama: "trama", estilo: "estilo", magia: "magia", mundo: "mundo",
  nomes: "nomes", glossario: "glossario", lugares: "lugares", tempo: "tempo", personagem: "personagens", personagens: "personagens", estrutura: "estrutura",
};
const SECTION_PHASE: Record<string, string> = {
  intencao: "intencao", premissa: "nucleo", trama: "nucleo", estilo: "voz", magia: "mundo", mundo: "mundo", nomes: "mundo",
  glossario: "mundo", lugares: "mundo", tempo: "mundo", personagens: "elenco", estrutura: "estrutura",
};
function sectionOf(key: string, given?: string) {
  const p = PREFIX_SECTION[key.split(".")[0]];
  if (p) return p;
  return given && SECTIONS[given] ? given : "outros";
}
const sameText = (a: string, b: string) => fold(a).replace(/\W+/g, " ").trim() === fold(b).replace(/\W+/g, " ").trim();

async function log(pid: string, itemId: string | null, key: string, action: string, before: string | null, after: string | null, actor: "autor" | "condutor") {
  await sql`INSERT INTO bible_log (project_id, item_id, key, action, before, after, actor) VALUES (${pid}, ${itemId}, ${key}, ${action}, ${before}, ${after}, ${actor})`;
}

interface Rec { op?: string; chave?: string; secao?: string; titulo?: string; texto?: string; prioridade?: number; trava?: string; motivo?: string; }
interface Applied { op: string; key: string; title: string; status?: string; itemId?: string; skipped?: string; before?: string; after?: string; }
interface Conflict { key: string; section: string; title: string; atual: string; novo: string; atualId: string; resolved?: string; }

async function insertItem(pid: string, key: string, section: string, title: string, body: string, status: string, msgId: string | null,
  extra: { priority?: number | null; blocks?: string | null; decidedBy?: string | null; supersedes?: string | null } = {}) {
  const [it] = await sql`INSERT INTO bible_items (project_id, key, section, title, body, status, priority, blocks, phase, decided_by, supersedes, source_message_id)
    VALUES (${pid}, ${key}, ${section}, ${title}, ${body}, ${status}, ${extra.priority ?? null}, ${extra.blocks ?? null}, ${SECTION_PHASE[section] ?? null},
      ${extra.decidedBy ?? null}, ${extra.supersedes ?? null}, ${msgId}) RETURNING id`;
  return it.id as string;
}

/** Grava um registro do Condutor respeitando as regras: decidido nunca é sobrescrito sem o autor escolher. */
async function applyRecord(pid: string, r: Rec, msgId: string | null, conflicts: Conflict[]): Promise<Applied | null> {
  const op = String(r.op ?? "").trim();
  const key = normKey(String(r.chave ?? ""));
  if (!key || !["decidir", "propor", "abrir", "alterar", "arquivar"].includes(op)) return null;
  const section = sectionOf(key, r.secao);
  const title = String(r.titulo ?? "").trim().slice(0, 160) || key;
  const body = String(r.texto ?? "").trim().slice(0, 8000);
  const [live] = await sql`SELECT id, status, body, title FROM bible_items WHERE project_id = ${pid} AND key = ${key} AND status IN ('decidido','proposta','aberto')`;
  const pr = Number.isInteger(r.prioridade) ? Math.min(3, Math.max(1, Number(r.prioridade))) : null;

  if (op === "arquivar") {
    if (!live) return { op, key, title, skipped: "não existe" };
    await sql`UPDATE bible_items SET status = 'arquivado', updated_at = now() WHERE id = ${live.id}`;
    await log(pid, live.id as string, key, "arquivado", live.body as string, null, "condutor");
    return { op, key, title: live.title as string, status: "arquivado", itemId: live.id as string };
  }
  if (!body && op !== "abrir") return { op, key, title, skipped: "sem texto" };

  if (op === "alterar") {
    if (!live) {
      const id = await insertItem(pid, key, section, title, body, "decidido", msgId, { decidedBy: "autor" });
      await log(pid, id, key, "decidido", null, body, "condutor");
      return { op, key, title, status: "decidido", itemId: id };
    }
    await sql`UPDATE bible_items SET status = 'alterado', updated_at = now() WHERE id = ${live.id}`;
    const id = await insertItem(pid, key, section, title, body, "decidido", msgId, { decidedBy: "autor", supersedes: live.id as string });
    await log(pid, id, key, "alterado", live.body as string, `${body}${r.motivo ? `\n(motivo: ${r.motivo})` : ""}`, "condutor");
    return { op, key, title, status: "decidido", itemId: id, before: live.body as string, after: body };
  }

  if (op === "decidir" || op === "propor") {
    const status = op === "decidir" ? "decidido" : "proposta";
    if (live?.status === "decidido") {
      if (sameText(live.body as string, body)) return { op, key, title, skipped: "já decidido igual" };
      conflicts.push({ key, section, title, atual: live.body as string, novo: body, atualId: live.id as string });
      return { op, key, title, skipped: "conflito" };
    }
    if (live) {
      if (live.status === "proposta" && status === "proposta" && sameText(live.body as string, body)) return { op, key, title, skipped: "igual" };
      await sql`UPDATE bible_items SET status = ${status}, body = ${body}, title = ${title}, priority = NULL, blocks = NULL,
        decided_by = ${op === "decidir" ? "autor" : "ia"}, source_message_id = ${msgId}, updated_at = now() WHERE id = ${live.id}`;
      await log(pid, live.id as string, key, op === "decidir" ? "decidido" : "proposto", live.body as string, body, "condutor");
      return { op, key, title, status, itemId: live.id as string };
    }
    const id = await insertItem(pid, key, section, title, body, status, msgId, { decidedBy: op === "decidir" ? "autor" : "ia" });
    await log(pid, id, key, op === "decidir" ? "decidido" : "proposto", null, body, "condutor");
    return { op, key, title, status, itemId: id };
  }

  // abrir
  if (live && live.status !== "aberto") return { op, key, title, skipped: "já tem resposta" };
  if (live) {
    await sql`UPDATE bible_items SET priority = ${pr ?? 3}, blocks = ${r.trava ?? null}, body = ${body || (live.body as string)}, updated_at = now() WHERE id = ${live.id}`;
    return { op, key, title, status: "aberto", itemId: live.id as string };
  }
  const id = await insertItem(pid, key, section, title, body, "aberto", msgId, { priority: pr ?? 3, blocks: r.trava ? String(r.trava).slice(0, 300) : null });
  await log(pid, id, key, "aberto", null, body || title, "condutor");
  return { op, key, title, status: "aberto", itemId: id };
}

// ───────────── conversa ─────────────
interface MsgRow { id: string; role: "user" | "assistant" | "note"; content: string; card: any; meta: any; created_at: string; }

/** Como uma mensagem do Condutor aparece no histórico enviado de volta a ele (a fala + a pergunta feita). */
function assistantAsText(m: MsgRow) {
  const c = m.card ?? {};
  const parts = [m.content];
  if (c.pergunta?.texto) {
    const opts = (c.pergunta.opcoes ?? []).map((o: any, i: number) => `${String.fromCharCode(65 + i)}) ${o.texto}`).join(" | ");
    parts.push(`[Perguntei: ${c.pergunta.texto}${opts ? ` Opções: ${opts}` : ""}${c.pergunta.recomendada ? ` Recomendei a ${String.fromCharCode(64 + c.pergunta.recomendada)}.` : ""}]`);
  }
  if (c.amostras) parts.push(`[Mostrei ${c.amostras.length} amostras de ${c.amostrasTipo === "luta" ? "luta (para decidir estilo.combate)" : "voz"}: ${c.amostras.map((a: any, i: number) => `${String.fromCharCode(65 + i)}) ${a.rotulo}`).join(", ")}]`);
  if (c.nomes) parts.push(`[Sugeri nomes: ${c.nomes.map((n: any) => n.nome).join(", ")}]`);
  if (c.fase?.concluida) parts.push(`[Fechei a fase e pedi aprovação do resumo]`);
  if (c.conflitos?.length) parts.push(`[Contradição com a bíblia mostrada ao autor: ${c.conflitos.map((x: Conflict) => x.key).join(", ")}]`);
  return parts.filter(Boolean).join("\n");
}

/** Retrato da bíblia para o Condutor. Fica igual por várias respostas, para o OpenRouter cobrar só 10% por ele
 *  (cache de contexto); o que mudou depois vai à parte, no fim do pedido. Um retrato novo é tirado quando muda a fase,
 *  quando as mudanças acumuladas ficam grandes ou quando o cache já expirou (mais de 1 h sem uso). */
async function bibleSnapshot(s: StudioRow, items: BibleItem[]) {
  const snap = s.data?.snap as { text: string; at: string; phase: string; done: string; used: string } | undefined;
  const done = s.phases_done.join(",");
  const nowIso = new Date().toISOString();
  if (snap?.text && snap.phase === s.phase && snap.done === done && Date.now() - Date.parse(snap.used) < 55 * 60000) {
    const changed = items.filter((i) => i.updated_at && Date.parse(i.updated_at) > Date.parse(snap.at));
    const archived = (await sql`SELECT key, title FROM bible_items WHERE project_id = ${s.project_id} AND status = 'arquivado' AND updated_at > ${snap.at} ORDER BY updated_at`) as unknown as { key: string; title: string }[];
    const delta = bibleDelta(changed, archived);
    if (delta.length <= SNAP_DELTA_MAX) {
      await sql`UPDATE studios SET data = data || jsonb_build_object('snap', (data->'snap') || jsonb_build_object('used', ${nowIso}::text)) WHERE id = ${s.id}`;
      return { snapshot: snap.text, delta };
    }
  }
  const [{ at }] = await sql`SELECT coalesce(max(updated_at), now()) AS at FROM bible_items WHERE project_id = ${s.project_id}`;
  const fresh = { text: bibleDigest(items, 90000), at: new Date(at as string).toISOString(), phase: s.phase, done, used: nowIso };
  await sql`UPDATE studios SET data = data || jsonb_build_object('snap', ${sql.json(fresh as never)}::jsonb) WHERE id = ${s.id}`;
  return { snapshot: fresh.text, delta: "" };
}

/** Lê a resposta do Condutor. Se ele escreveu a fala como texto fora do JSON, aproveita esse texto como fala. */
function readTurn<T extends { fala?: string }>(raw: string): T {
  const out = parseJson<T>(raw);
  if (!String(out.fala ?? "").trim()) {
    const t = raw.replace(/```(?:json)?/gi, "");
    const a = t.indexOf("{"), b = t.lastIndexOf("}");
    const prose = (a >= 0 && b > a ? `${t.slice(0, a)} ${t.slice(b + 1)}` : "").trim();
    if (prose.length > 2) out.fala = prose;
  }
  return out;
}
function turnIsEmpty(o: { fala?: string; registros?: unknown[]; pergunta?: { texto?: string }; ferramenta?: { nome?: string }; fase?: { concluida?: boolean } }) {
  return !String(o.fala ?? "").trim() && !(o.registros?.length) && !o.pergunta?.texto && !o.ferramenta?.nome && !o.fase?.concluida;
}

async function historyFor(s: StudioRow) {
  // tudo desde o último resumo (no máximo SUMMARIZE_AFTER + folga): a conversa só cresce no fim, o que mantém o cache válido
  const rows = (await sql`SELECT id, role, content, card, meta, created_at FROM studio_messages WHERE studio_id = ${s.id}
    ${s.summarized_until ? sql`AND created_at > ${s.summarized_until}` : sql``} ORDER BY created_at DESC LIMIT ${SUMMARIZE_AFTER + 12}`) as unknown as MsgRow[];
  const out: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of rows.reverse()) {
    const role = m.role === "assistant" ? "assistant" : "user";
    const content = m.role === "assistant" ? assistantAsText(m) : m.role === "note" ? `(nota do sistema: ${m.content})` : m.content;
    if (!content.trim()) continue; // mensagem vazia: a IA recusa blocos de texto vazios
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += `\n\n${content}`;
    else out.push({ role, content });
  }
  while (out.length && out[0].role === "assistant") out.shift(); // começa sempre pelo autor
  return out;
}

async function knownNames(pid: string, items: BibleItem[]) {
  const fromEntries = (await sql`SELECT title FROM entries WHERE project_id = ${pid} AND type = 'character'`).map((r) => String(r.title));
  const fromBible = items.filter((i) => i.key.startsWith("personagem.") && i.key.endsWith(".nome")).map((i) => i.body.split(/\s+—\s+|\n/)[0].trim());
  return [...new Set([...fromEntries, ...fromBible].filter(Boolean))].slice(0, 200);
}

async function maybeSummarize(s: StudioRow, userId: string) {
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM studio_messages WHERE studio_id = ${s.id} ${s.summarized_until ? sql`AND created_at > ${s.summarized_until}` : sql``}`;
  if (n <= SUMMARIZE_AFTER) return;
  const old = (await sql`SELECT id, role, content, card, meta, created_at FROM studio_messages WHERE studio_id = ${s.id}
    ${s.summarized_until ? sql`AND created_at > ${s.summarized_until}` : sql``} ORDER BY created_at ASC LIMIT ${n - HISTORY}`) as unknown as MsgRow[];
  if (!old.length) return;
  const transcript = old.map((m) => `${m.role === "assistant" ? "Condutor" : m.role === "note" ? "Sistema" : "Escritor"}: ${m.role === "assistant" ? assistantAsText(m) : m.content}`).join("\n").slice(0, 60000);
  try {
    const cfg = await agentConfig(s.project_id, "summarizer");
    const r = await runAgent(cfg, summaryMessages(s.summary, transcript), { projectId: s.project_id, userId, action: "studio_summary", maxTokens: 1200 });
    await sql`UPDATE studios SET summary = ${r.text.trim().slice(0, 4000)}, summarized_until = ${old[old.length - 1].created_at}, updated_at = now() WHERE id = ${s.id}`;
  } catch { /* o resumo pode esperar a próxima rodada */ }
}

/** O que já existe da estrutura, em poucas linhas, para o Condutor. */
async function outlineSummary(pid: string) {
  const a = await arcRow(pid);
  const ch = await chaptersText(pid, true);
  const [{ s, p }] = await sql`SELECT (SELECT count(*)::int FROM story_secrets WHERE project_id = ${pid}) AS s, (SELECT count(*)::int FROM story_promises WHERE project_id = ${pid}) AS p`;
  const jobs = await sql`SELECT kind, status, error FROM outline_jobs WHERE project_id = ${pid} ORDER BY created_at DESC LIMIT 3`;
  return [a ? arcText(a) : "Arco: ainda não feito.", ch ? `Capítulos:\n${ch.slice(0, 8000)}` : "Capítulos: ainda não feitos.", `Segredos cadastrados: ${s}; promessas: ${p}.`,
    jobs.length ? `Últimas tarefas: ${jobs.map((j) => `${JOB_LABEL[j.kind] ?? j.kind} (${j.status === "running" ? "em andamento" : j.status === "done" ? "pronta" : `falhou: ${j.error}`})`).join("; ")}` : ""].filter(Boolean).join("\n");
}

// ───────────── Guardião: fichas e Guia de Estilo ─────────────
const GUIDE_LABEL: Record<string, string> = { intencao: "Intenção do livro", nucleo: "Premissa", voz: "Voz e estilo", mundo: "Mundo, nomes e magia na prosa" };

async function setMaterialize(sid: string, phase: string, value: unknown) {
  await sql`UPDATE studios SET data = data || jsonb_build_object('materialize', coalesce(data->'materialize', '{}'::jsonb) || jsonb_build_object(${phase}::text, ${sql.json(value as never)}::jsonb)), updated_at = now() WHERE id = ${sid}`;
}

async function runMaterialize(s: StudioRow, phase: string, userId: string) {
  const startedAt = new Date().toISOString();
  try {
    const items = await liveItems(s.project_id);
    const mine = items.filter((i) => i.status === "decidido" && (i.phase === phase || (!i.phase && phase === s.phase)));
    const others = items.filter((i) => i.status === "decidido" && !mine.includes(i));
    const digest = `## Itens desta fase\n${bibleDigest(mine, 50000)}\n\n## Contexto (outras fases, já decidido)\n${bibleDigest(others, 20000)}`;
    const cfg = await agentConfig(s.project_id, "guardian");
    const r = await runJsonAgent(cfg, materializeMessages(phase, digest), { projectId: s.project_id, userId, action: `studio_materialize_${phase}`, maxTokens: 14000 });
    const out = parseJson<{ guia?: string; fichas?: Ficha[]; relacoes?: { de?: string; para?: string; tipo?: string }[] }>(r.text);
    const [p] = await sql`SELECT user_id, style_guide FROM projects WHERE id = ${s.project_id}`;
    let guide = false;
    if (out.guia?.trim() && GUIDE_LABEL[phase]) {
      await sql`UPDATE projects SET style_guide = ${putBlock(String(p.style_guide ?? ""), GUIDE_LABEL[phase], out.guia)}, updated_at = now() WHERE id = ${s.project_id}`;
      guide = true;
    }
    const ids = await upsertEntries(s.project_id, p.user_id as string, out.fichas ?? [], "criacao");
    const rel = out.relacoes?.length ? await linkEntries(s.project_id, out.relacoes, ids) : 0;
    await setMaterialize(s.id, phase, { status: "done", at: new Date().toISOString(), startedAt, fichas: ids.size, relacoes: rel, guide, model: r.model, costUsd: r.costUsd });
  } catch (e) {
    await setMaterialize(s.id, phase, { status: "failed", startedAt, error: ((e as Error).message ?? "erro").slice(0, 400) });
  }
}

function startMaterialize(s: StudioRow, phase: string, userId: string) {
  void setMaterialize(s.id, phase, { status: "running", startedAt: new Date().toISOString() }).then(() => runMaterialize(s, phase, userId));
}

// ───────────── visão geral ─────────────
async function overview(s: StudioRow) {
  const items = await liveItems(s.project_id);
  const keys = items.map((i) => i.key);
  const mat = (s.data?.materialize ?? {}) as Record<string, any>;
  const chatMode = (await providerFor(s.project_id)) === "claude_chat";
  const lastChange = new Map<string, number>();
  for (const r of await sql`SELECT phase, max(updated_at) AS t FROM bible_items WHERE project_id = ${s.project_id} AND status IN ('decidido','alterado','arquivado') GROUP BY phase`)
    lastChange.set(String(r.phase), Date.parse(String(r.t)));
  const phases = PHASES.map((p) => {
    const m = mat[p.key];
    if (m?.status === "running" && Date.now() - Date.parse(m.startedAt) > STALE_MIN * (chatMode ? 5 : 1) * 60000) m.status = "failed", m.error = "interrompido";
    return {
      key: p.key, title: p.title, goal: p.goal, done: s.phases_done.includes(p.key), current: s.phase === p.key,
      progress: phaseProgress(p, keys), topics: p.topics.map((t) => ({ key: t.key, title: t.title, required: !!t.required })),
      materialize: m ? { ...m, stale: m.status === "done" && (lastChange.get(p.key) ?? 0) > Date.parse(m.at) } : null,
    };
  });
  const counts = { decidido: 0, proposta: 0, aberto: 0 } as Record<string, number>;
  for (const i of items) counts[i.status] = (counts[i.status] ?? 0) + 1;
  const busy = !!s.busy_since && Date.now() - Date.parse(s.busy_since) < BUSY_MIN * 60000;
  return { studio: { id: s.id, phase: s.phase, phasesDone: s.phases_done, mode: s.mode, busy }, phases, counts, sections: SECTIONS };
}

const GREETING = "Olá! Eu sou o Condutor e vou conduzir a criação do seu livro em conversa: uma pergunta por vez, sempre com opções, a minha recomendação e as saídas \"decide você\" e \"deixa em aberto\". Nada entra na bíblia como decidido sem o seu sim — ela vai crescendo aqui ao lado.\n\nVamos começar pela história, não pelo sistema.";
const FIRST_Q = {
  decidindo: "A cena que você mais quer escrever",
  por_que: "Ela é o centro: o mundo, a magia e os personagens vão ser construídos para servir a ela.",
  texto: "Qual cena você mais quer escrever neste livro? Descreva do jeito que vier, sem se preocupar com nomes ou detalhes.",
  opcoes: [], recomendada: null, motivo: "",
};

export async function studioRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.post("/projects/:pid/studio", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const [ex] = await sql`SELECT id FROM studios WHERE project_id = ${pid}`;
    if (ex) return { ok: true, id: ex.id };
    const [{ e }] = await sql`SELECT count(*)::int AS e FROM entries WHERE project_id = ${pid}`;
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM manuscript_nodes WHERE project_id = ${pid}`;
    if (e > 0 || n > 0) throw httpError(409, "A criação com o Condutor é só para mundos novos (este já tem fichas ou capítulos).");
    const [s] = await sql`INSERT INTO studios (project_id, user_id) VALUES (${pid}, ${req.user.sub}) RETURNING id`;
    await sql`INSERT INTO studio_messages (studio_id, role, content, card) VALUES (${s.id}, 'assistant', ${GREETING}, ${sql.json({ pergunta: FIRST_Q } as never)})`;
    return { ok: true, id: s.id };
  });

  app.get("/projects/:pid/studio", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const [row] = await sql`SELECT id FROM studios WHERE project_id = ${pid}`;
    if (!row) return { studio: null };
    return overview(await loadStudio(req.user.sub, pid));
  });

  app.get("/projects/:pid/studio/messages", async (req) => {
    const { pid } = req.params as { pid: string };
    const s = await loadStudio(req.user.sub, pid);
    const q = z.object({ before: z.string().optional() }).parse(req.query);
    const rows = await sql`SELECT id, role, content, card, meta, created_at FROM studio_messages WHERE studio_id = ${s.id}
      ${q.before ? sql`AND created_at < ${q.before}` : sql``} ORDER BY created_at DESC LIMIT 80`;
    return { messages: rows.reverse(), more: rows.length === 80 };
  });

  app.get("/projects/:pid/studio/bible", async (req) => {
    const { pid } = req.params as { pid: string };
    await loadStudio(req.user.sub, pid);
    const items = await sql`SELECT id, key, section, title, body, status, priority, blocks, phase, decided_by, supersedes, updated_at FROM bible_items
      WHERE project_id = ${pid} AND status IN ('decidido','proposta','aberto') ORDER BY section, created_at`;
    const logRows = await sql`SELECT id, key, action, before, after, actor, created_at FROM bible_log WHERE project_id = ${pid} ORDER BY created_at DESC LIMIT 150`;
    return { items, log: logRows };
  });

  // um turno do Condutor: guarda a mensagem do autor (se houver) e devolve a resposta
  app.post("/projects/:pid/studio/turn", async (req) => {
    const { pid } = req.params as { pid: string };
    const b = z.object({
      text: z.string().trim().max(20000).optional(), attach: z.string().max(20000).optional(), kickoff: z.boolean().optional(),
      kind: z.enum(["text", "option", "decide", "later", "sample", "names", "dictation"]).optional(),
    }).parse(req.body);
    let s = await loadStudio(req.user.sub, pid);
    if (s.busy_since && Date.now() - Date.parse(s.busy_since) < BUSY_MIN * 60000) throw httpError(409, "O Condutor ainda está respondendo a mensagem anterior.");
    const [lock] = await sql`UPDATE studios SET busy_since = now() WHERE id = ${s.id} AND (busy_since IS NULL OR (busy_since < now() - make_interval(mins => ${BUSY_MIN}) AND ${noOpenHandoff(pid, 'studio_turn%')})) RETURNING id`;
    if (!lock) throw httpError(409, "O Condutor ainda está respondendo a mensagem anterior.");
    let userMsg: unknown = null;
    try {
      if (b.text) {
        const content = b.attach ? `${b.text}\n\n${b.attach}` : b.text;
        [userMsg] = await sql`INSERT INTO studio_messages (studio_id, role, content, meta) VALUES (${s.id}, 'user', ${content}, ${sql.json({ display: b.text, kind: b.kind ?? "text" } as never)})
          RETURNING id, role, content, card, meta, created_at`;
      }
      const items = await liveItems(pid);
      const phase = PHASE_BY_KEY.get(s.phase) ?? PHASES[0];
      const cfg = await agentConfig(pid, "conductor");
      const names = await knownNames(pid, items);
      const outline = phase.key === "estrutura" || s.phases_done.includes("elenco") ? await outlineSummary(pid) : "";
      const { snapshot, delta } = await bibleSnapshot(s, items);
      const ctx = { phase, covered: phaseProgress(phase, items.map((i) => i.key)).covered, snapshot, delta, summary: s.summary, mode: s.mode, phasesDone: s.phases_done, kickoff: !!b.kickoff && !b.text, names, outline,
        askCombat: s.phases_done.includes("voz") && phase.key !== "voz" && !items.some((i) => i.key === COMBAT_KEY),
        structures: phase.key === "estrutura" ? STRUCTURES.map((x) => `- ${x.key}: ${x.name} — ${x.summary} (boa para: ${x.bestFor})`).join("\n") : "" };
      const history = await historyFor(s);
      type TurnOut = { fala?: string; registros?: Rec[]; pergunta?: any; ferramenta?: any; fase?: { concluida?: boolean; resumo?: string }; modo?: string };
      const msgs = conductorMessages(cfg, ctx, history);
      let r = await runJsonAgent(cfg, msgs, { projectId: pid, userId: req.user.sub, action: "studio_turn", maxTokens: 6000 });
      let out = readTurn<TurnOut>(r.text);
      if (turnIsEmpty(out)) {
        // resposta sem fala e sem nada para mostrar: pede de novo uma vez, lembrando o formato
        console.warn(`[condutor] resposta vazia (${r.text.length} caracteres): ${r.text.slice(0, 300).replace(/\s+/g, " ")}`);
        const again = [...msgs.slice(0, -1), { ...msgs[msgs.length - 1], content: `${msgs[msgs.length - 1].content}\n\n(Sua resposta anterior veio vazia. Responda agora com o objeto JSON completo do formato, com "fala" preenchida.)` }];
        const r2 = await runJsonAgent(cfg, again, { projectId: pid, userId: req.user.sub, action: "studio_turn_vazia", maxTokens: 6000 });
        r = { ...r2, costUsd: r.costUsd + r2.costUsd };
        out = readTurn<TurnOut>(r.text);
        if (turnIsEmpty(out)) throw httpError(422, "O Condutor respondeu vazio. Clique em Tentar de novo.");
      }
      const [am] = await sql`INSERT INTO studio_messages (studio_id, role, content, meta) VALUES (${s.id}, 'assistant', ${String(out.fala ?? "").trim()}, ${sql.json({ model: r.model, costUsd: r.costUsd } as never)}) RETURNING id`;
      const conflicts: Conflict[] = [];
      const applied: Applied[] = [];
      for (const rec of (out.registros ?? []).slice(0, 40)) {
        const a = await applyRecord(pid, rec, am.id as string, conflicts);
        if (a) applied.push(a);
      }
      const card: Record<string, unknown> = {};
      let cost = r.costUsd;
      const q = out.pergunta;
      if (q && typeof q === "object" && q.texto) {
        const opcoes = (Array.isArray(q.opcoes) ? q.opcoes : []).slice(0, 5).map((o: any) => ({ texto: String(o?.texto ?? o ?? "").trim(), consequencia: String(o?.consequencia ?? "").trim() })).filter((o: any) => o.texto);
        const rec = Number(q.recomendada);
        card.pergunta = { decidindo: String(q.decidindo ?? ""), por_que: String(q.por_que ?? ""), texto: String(q.texto), opcoes,
          recomendada: Number.isInteger(rec) && rec >= 1 && rec <= opcoes.length ? rec : null, motivo: String(q.motivo ?? "") };
      }
      const tool = out.ferramenta;
      if (tool?.nome === "amostras") {
        const wcfg = await agentConfig(pid, "writer");
        const fight = String(tool.tipo ?? "") === "luta";
        const scene = String(tool.cena ?? "").trim() || items.find((i) => i.key === "intencao.cena_desejada")?.body || "a cena que o autor mais quer escrever";
        const sr = await runJsonAgent(wcfg, (fight ? combatSamplesMessages : samplesMessages)(wcfg, bibleDigest(items, 20000), scene), { projectId: pid, userId: req.user.sub, action: "studio_samples", maxTokens: 6000 });
        cost += sr.costUsd;
        card.amostras = (parseJson<{ amostras?: any[] }>(sr.text).amostras ?? []).slice(0, 3).map((a) => ({ rotulo: String(a.rotulo ?? ""), como: String(a.como ?? ""), texto: String(a.texto ?? "") })).filter((a) => a.texto);
        if (fight) card.amostrasTipo = "luta";
        delete card.pergunta;
      } else if (tool?.nome === "nomes") {
        const lcfg = await agentConfig(pid, "linguist");
        const rules = items.filter((i) => i.status === "decidido" && (i.section === "nomes" || i.section === "glossario")).map((i) => `- ${i.title}: ${i.body}`).join("\n");
        const count = Math.min(14, Math.max(4, Number(tool.quantidade) || 8));
        const nr = await runJsonAgent(lcfg, namesMessages(lcfg, rules, String(tool.tipo ?? "pessoas"), count, names, tool.cultura ? String(tool.cultura) : undefined), { projectId: pid, userId: req.user.sub, action: "studio_names", maxTokens: 3500 });
        cost += nr.costUsd;
        const list = (parseJson<{ nomes?: { nome?: string; nota?: string }[] }>(nr.text).nomes ?? []).filter((n) => n?.nome).map((n) => ({ nome: String(n.nome).trim(), nota: String(n.nota ?? "").trim() }));
        card.nomes = list.map((n) => ({ ...n, parecido: nameClashes([...names, n.nome]).some((c) => c.a === n.nome.split(/\s+/)[0] || c.b === n.nome.split(/\s+/)[0]) }));
        card.nomesTipo = String(tool.tipo ?? "pessoas");
        delete card.pergunta;
      }
      else if (tool?.nome === "arquiteto" || tool?.nome === "elenco") {
        const kind = tool.nome === "elenco" ? "elenco" : (["arco", "capitulos", "cenas"].includes(tool.camada) ? tool.camada : "arco");
        try {
          const job = await startOutlineJob(pid, req.user.sub, kind, {
            estrutura: tool.estrutura ? String(tool.estrutura) : undefined, quantidade: Number(tool.quantidade) || undefined,
            capitulos: Array.isArray(tool.capitulos) ? tool.capitulos.map(Number).filter(Number.isInteger).slice(0, 4) : undefined,
            instrucao: tool.instrucao ? String(tool.instrucao).slice(0, 2000) : undefined, foco: tool.foco ? String(tool.foco).slice(0, 2000) : undefined, fromChat: true,
          });
          card.tarefa = { id: job.id, kind, label: JOB_LABEL[kind] };
        } catch (e) { card.tarefa = { id: null, kind, label: JOB_LABEL[kind], error: (e as Error).message }; }
        delete card.pergunta;
      }
      if (conflicts.length) card.conflitos = conflicts;
      // mudança propaga: cada decisão alterada abre a análise do que ela afeta; regras de estilo viram regras aprendidas
      const impactos: string[] = [];
      for (const a of applied) {
        if (a.key.startsWith("estilo.regra.")) await syncRuleFromBible(pid, a.key);
        await syncCombatFromBible(pid, a.key);
        if (a.op === "alterar" && a.before) { const iid = await startImpact(pid, req.user.sub, a.key, a.title, a.before, a.after ?? ""); if (iid) impactos.push(iid); }
      }
      if (impactos.length) card.impactos = impactos;
      if (applied.length) card.registros = applied.map(({ before, after, ...x }) => x);
      if (out.fase?.concluida) card.fase = { concluida: true, fase: s.phase, resumo: String(out.fase.resumo ?? "") };
      const mode = out.modo === "proposta" || out.modo === "entrevista" ? out.modo : s.mode;
      const [assistant] = await sql`UPDATE studio_messages SET card = ${Object.keys(card).length ? sql.json(card as never) : null}, meta = meta || ${sql.json({ costUsd: cost } as never)}
        WHERE id = ${am.id} RETURNING id, role, content, card, meta, created_at`;
      await sql`UPDATE studios SET mode = ${mode}, busy_since = NULL, updated_at = now() WHERE id = ${s.id}`;
      s = await loadStudio(req.user.sub, pid);
      void maybeSummarize(s, req.user.sub);
      return { user: userMsg, assistant, costUsd: cost };
    } catch (e) {
      await sql`UPDATE studios SET busy_since = NULL WHERE id = ${s.id}`;
      throw e;
    }
  });

  // ações do autor sobre um item da bíblia
  app.post("/projects/:pid/studio/items/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await loadStudio(req.user.sub, pid);
    const b = z.object({ action: z.enum(["aprovar", "recusar", "desfazer", "reabrir", "arquivar", "editar", "decidir"]), body: z.string().trim().max(8000).optional(), title: z.string().trim().max(160).optional() }).parse(req.body);
    const [it] = await sql`SELECT * FROM bible_items WHERE id = ${id} AND project_id = ${pid}`;
    if (!it) throw httpError(404, "Item não encontrado.");
    const key = it.key as string;
    switch (b.action) {
      case "aprovar":
        if (it.status !== "proposta") throw httpError(409, "Só propostas podem ser aprovadas.");
        await sql`UPDATE bible_items SET status = 'decidido', decided_by = 'autor', body = ${b.body ?? it.body}, updated_at = now() WHERE id = ${id}`;
        await log(pid, id, key, "aprovado", it.body as string, b.body ?? (it.body as string), "autor"); break;
      case "recusar":
        await sql`UPDATE bible_items SET status = 'arquivado', updated_at = now() WHERE id = ${id}`;
        await log(pid, id, key, "recusado", it.body as string, null, "autor"); break;
      case "desfazer": { // volta uma decisão gravada pelo Condutor para proposta (ou restaura a versão anterior, se foi alteração)
        if (it.status !== "decidido") throw httpError(409, "Só decisões podem ser desfeitas.");
        if (it.supersedes) {
          await sql`UPDATE bible_items SET status = 'arquivado', updated_at = now() WHERE id = ${id}`;
          await sql`UPDATE bible_items SET status = 'decidido', updated_at = now() WHERE id = ${it.supersedes} AND status = 'alterado'`;
        } else await sql`UPDATE bible_items SET status = 'proposta', decided_by = 'ia', updated_at = now() WHERE id = ${id}`;
        await log(pid, id, key, "desfeito", it.body as string, null, "autor"); break;
      }
      case "reabrir":
        await sql`UPDATE bible_items SET status = 'arquivado', updated_at = now() WHERE id = ${id}`;
        await insertItem(pid, key, it.section as string, it.title as string, "", "aberto", null, { priority: 2 });
        await log(pid, id, key, "aberto", it.body as string, null, "autor"); break;
      case "arquivar":
        await sql`UPDATE bible_items SET status = 'arquivado', updated_at = now() WHERE id = ${id}`;
        await log(pid, id, key, "arquivado", it.body as string, null, "autor"); break;
      case "decidir": // responder uma pendência direto pelo painel
      case "editar": {
        if (!b.body) throw httpError(400, "Escreva o texto.");
        if (it.status === "decidido" && !sameText(it.body as string, b.body)) {
          await sql`UPDATE bible_items SET status = 'alterado', updated_at = now() WHERE id = ${id}`;
          await insertItem(pid, key, it.section as string, b.title ?? (it.title as string), b.body, "decidido", null, { decidedBy: "autor", supersedes: id });
          await log(pid, id, key, "alterado", it.body as string, b.body, "autor");
          const iid = await startImpact(pid, req.user.sub, key, (b.title ?? it.title) as string, it.body as string, b.body);
          if (iid) await sql`INSERT INTO studio_messages (studio_id, role, content, card) SELECT id, 'note', ${`Você alterou "${b.title ?? it.title}". O Guardião está procurando o que isso afeta.`}, ${sql.json({ impacto: iid } as never)} FROM studios WHERE project_id = ${pid}`;
        } else {
          const status = b.action === "decidir" || it.status === "decidido" ? "decidido" : it.status;
          await sql`UPDATE bible_items SET body = ${b.body}, title = ${b.title ?? it.title}, status = ${status}, decided_by = ${status === "decidido" ? "autor" : it.decided_by}, priority = ${status === "aberto" ? it.priority : null}, updated_at = now() WHERE id = ${id}`;
          await log(pid, id, key, b.action === "decidir" ? "decidido" : "editado", it.body as string, b.body, "autor");
        }
      }
    }
    await syncRuleFromBible(pid, key);
    await syncCombatFromBible(pid, key);
    return { ok: true };
  });

  // contradição: o autor escolhe qual versão vale
  app.post("/projects/:pid/studio/conflict", async (req) => {
    const { pid } = req.params as { pid: string };
    const s = await loadStudio(req.user.sub, pid);
    const b = z.object({ messageId: z.string().uuid(), key: z.string(), choice: z.enum(["manter", "trocar"]) }).parse(req.body);
    const [m] = await sql`SELECT id, card FROM studio_messages WHERE id = ${b.messageId} AND studio_id = ${s.id}`;
    const c = ((m?.card?.conflitos ?? []) as Conflict[]).find((x) => x.key === b.key);
    if (!m || !c) throw httpError(404, "Contradição não encontrada.");
    if (c.resolved) return { ok: true };
    if (b.choice === "trocar") {
      const [live] = await sql`SELECT id, body FROM bible_items WHERE project_id = ${pid} AND key = ${c.key} AND status = 'decidido'`;
      if (live) await sql`UPDATE bible_items SET status = 'alterado', updated_at = now() WHERE id = ${live.id}`;
      const nid = await insertItem(pid, c.key, c.section, c.title, c.novo, "decidido", m.id as string, { decidedBy: "autor", supersedes: (live?.id as string) ?? null });
      await log(pid, nid, c.key, "alterado", (live?.body as string) ?? null, c.novo, "autor");
      await syncRuleFromBible(pid, c.key);
      await syncCombatFromBible(pid, c.key);
      const iid = await startImpact(pid, req.user.sub, c.key, c.title, c.atual, c.novo);
      if (iid) await sql`INSERT INTO studio_messages (studio_id, role, content, card) VALUES (${s.id}, 'note', ${`O Guardião está procurando o que a mudança em "${c.title}" afeta.`}, ${sql.json({ impacto: iid } as never)})`;
    } else await log(pid, c.atualId, c.key, "mantido", c.atual, null, "autor");
    const card = { ...m.card, conflitos: (m.card.conflitos as Conflict[]).map((x) => (x.key === b.key ? { ...x, resolved: b.choice } : x)) };
    await sql`UPDATE studio_messages SET card = ${sql.json(card as never)} WHERE id = ${m.id}`;
    await sql`INSERT INTO studio_messages (studio_id, role, content) VALUES (${s.id}, 'note', ${b.choice === "trocar" ? `O autor trocou "${c.title}" pela versão nova.` : `O autor manteve a versão atual de "${c.title}".`})`;
    return { ok: true };
  });

  // aprovar o resumo de uma fase: grava, gera fichas e Guia de Estilo e passa para a próxima
  app.post("/projects/:pid/studio/phase/approve", async (req) => {
    const { pid } = req.params as { pid: string };
    const s = await loadStudio(req.user.sub, pid);
    const b = z.object({ phase: z.string(), messageId: z.string().uuid().optional() }).parse(req.body);
    if (!PHASE_BY_KEY.has(b.phase)) throw httpError(400, "Fase desconhecida.");
    const done = [...new Set([...s.phases_done, b.phase])];
    const next = PHASE_ORDER.find((k) => !done.includes(k)) ?? s.phase;
    await sql`UPDATE studios SET phases_done = ${done}, phase = ${next}, updated_at = now() WHERE id = ${s.id}`;
    if (b.messageId) await sql`UPDATE studio_messages SET card = jsonb_set(card, '{fase,aprovada}', 'true'::jsonb) WHERE id = ${b.messageId} AND studio_id = ${s.id} AND card ? 'fase'`;
    const title = PHASE_BY_KEY.get(b.phase)!.title;
    const all = done.length === PHASE_ORDER.length;
    const mat = !!PHASE_BY_KEY.get(b.phase)!.materialize;
    await sql`INSERT INTO studio_messages (studio_id, role, content) VALUES (${s.id}, 'note', ${`Fase "${title}" aprovada.${mat ? " O Guardião está gerando as fichas e o Guia de Estilo dela." : ""}${all ? "" : ` Próxima fase: ${PHASE_BY_KEY.get(next)!.title}.`}`})`;
    if (PHASE_BY_KEY.get(b.phase)!.materialize) startMaterialize(s, b.phase, req.user.sub);
    return { ok: true, next, all };
  });

  app.post("/projects/:pid/studio/phase/:phase/materialize", async (req) => {
    const { pid, phase } = req.params as { pid: string; phase: string };
    const s = await loadStudio(req.user.sub, pid);
    if (!PHASE_BY_KEY.has(phase)) throw httpError(400, "Fase desconhecida.");
    if ((s.data?.materialize?.[phase] as any)?.status === "running") throw httpError(409, "Já está gerando.");
    startMaterialize(s, phase, req.user.sub);
    return { ok: true };
  });

  // voltar (ou pular) para uma fase
  app.put("/projects/:pid/studio/phase", async (req) => {
    const { pid } = req.params as { pid: string };
    const s = await loadStudio(req.user.sub, pid);
    const b = z.object({ phase: z.string() }).parse(req.body);
    if (!PHASE_BY_KEY.has(b.phase)) throw httpError(400, "Fase desconhecida.");
    if (b.phase !== s.phase) {
      await sql`UPDATE studios SET phase = ${b.phase}, updated_at = now() WHERE id = ${s.id}`;
      await sql`INSERT INTO studio_messages (studio_id, role, content) VALUES (${s.id}, 'note', ${`O autor foi para a fase "${PHASE_BY_KEY.get(b.phase)!.title}".`})`;
    }
    return { ok: true };
  });

  app.put("/projects/:pid/studio/mode", async (req) => {
    const { pid } = req.params as { pid: string };
    const s = await loadStudio(req.user.sub, pid);
    const b = z.object({ mode: z.enum(["entrevista", "proposta"]) }).parse(req.body);
    await sql`UPDATE studios SET mode = ${b.mode}, updated_at = now() WHERE id = ${s.id}`;
    return { ok: true };
  });
}
