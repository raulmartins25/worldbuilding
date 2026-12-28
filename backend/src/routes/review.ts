// Sala de Revisão: estimativa de custo, rodar os revisores num capítulo/cena (em segundo plano),
// acompanhar o andamento e marcar cada comentário como aplicado, ignorado ou feito.
import { noOpenHandoffCol } from "../lib/handoff";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError } from "../lib/guard";
import { agentConfig, authorBlock, runAgent } from "../lib/agentRunner";
import { AGENT_BY_KEY, MODELS } from "../lib/agents";
import {
  REVIEW_AGENTS, type ReviewAgent, loadReviewContext, buildPrompt, estimateTokens, parseComments, anchorQuote, normMap, SEVERITY,
} from "../lib/review";

const STALE_MIN = 20;
/** Junta as variações que os modelos usam ("eco", "espelhamento"…) numa categoria só, para filtrar. */
const normCategory = (agent: string, tipo?: string) => {
  const t = (tipo ?? "").toString().trim().slice(0, 60);
  if (agent === "dialogue" && /espelh|\beco\b|ecos\b/i.test(t)) return "troca espelhada";
  if (agent === "critic") { const m = t.toLowerCase(); return /vered/.test(m) ? "veredito" : /cans/.test(m) ? "cansou" : /confus/.test(m) ? "confuso" : /clich/.test(m) ? "clichê" : /emo/.test(m) ? "faltou emoção" : t || null; }
  return t || null;
}; // rodada "rodando" há mais que isso = perdida (ex.: o servidor reiniciou)

async function nodeOf(userId: string, nodeId: string) {
  const [n] = await sql`
    SELECT n.id, n.project_id, n.kind::text AS kind, n.word_count, length(coalesce(n.body_text, '')) AS chars,
           (SELECT count(*)::int FROM manuscript_nodes c WHERE c.parent_id = n.id) AS children
    FROM manuscript_nodes n JOIN projects p ON p.id = n.project_id
    WHERE n.id = ${nodeId} AND p.user_id = ${userId}`;
  if (!n) throw httpError(404, "node_not_found");
  return n as { id: string; project_id: string; kind: string; word_count: number; chars: number; children: number };
}

const RUN_COLS = sql`id, status, agents, word_count AS "wordCount", cost_usd::float AS "costUsd", created_at AS "createdAt", finished_at AS "finishedAt"`;
const COMMENT_COLS = sql`id, run_id AS "runId", agent_key AS "agent", severity, category, quote, message, suggestion, anchored, position, status, note_id AS "noteId"`;

async function expireStale(nodeId: string) {
  await sql`
    UPDATE review_runs SET status = 'failed', finished_at = now(),
      agents = (SELECT coalesce(jsonb_agg(CASE WHEN a->>'status' IN ('pending','running')
                 THEN a || '{"status":"failed","error":"interrompido (o servidor reiniciou)"}'::jsonb ELSE a END), '[]'::jsonb)
                FROM jsonb_array_elements(agents) a)
    WHERE node_id = ${nodeId} AND status = 'running' AND created_at < now() - make_interval(mins => ${STALE_MIN}) AND ${noOpenHandoffCol("review_runs.project_id")}`;
}

async function setAgent(runId: string, i: number, patch: Record<string, unknown>) {
  await sql`UPDATE review_runs SET agents = jsonb_set(agents, ${[String(i)]}::text[], agents -> (${i})::int || ${sql.json(patch as never)}) WHERE id = ${runId}`;
}

/** Roda os revisores em paralelo; cada um grava os próprios comentários assim que termina. */
async function runReview(runId: string, projectId: string, nodeId: string, userId: string, agents: ReviewAgent[]) {
  let ctx;
  try { ctx = await loadReviewContext(projectId, nodeId); } catch (e) {
    await sql`UPDATE review_runs SET status = 'failed', finished_at = now() WHERE id = ${runId}`;
    throw e;
  }
  const norm = normMap(ctx.text);
  const results = await Promise.allSettled(agents.map(async (key, i) => {
    const cfg = await agentConfig(projectId, key);
    await setAgent(runId, i, { status: "running", model: cfg.model });
    const p = buildPrompt(key, ctx, authorBlock(cfg));
    try {
      const run = await runAgent(cfg, [{ role: "system", content: p.system }, { role: "user", content: p.user }],
        { projectId, userId, action: "review", maxTokens: 12000 });
      const list = parseComments(run.text).slice(0, p.max);
      const rows = list.map((c) => {
        const a = c.trecho ? anchorQuote(ctx.text, norm, String(c.trecho)) : null;
        const sug = (c.sugestao ?? "").toString().trim();
        return {
          run_id: runId, project_id: projectId, node_id: nodeId, agent_key: key,
          severity: SEVERITY(c.gravidade), category: normCategory(key, c.tipo),
          quote: a?.quote ?? (c.trecho ? String(c.trecho).slice(0, 500) : null),
          message: String(c.problema).trim().slice(0, 2000),
          suggestion: sug && a && sug !== a.quote ? sug.slice(0, 3000) : null,
          anchored: !!a, position: a?.position ?? 1_000_000_000,
        };
      });
      if (rows.length) await sql`INSERT INTO review_comments ${sql(rows)}`;
      await setAgent(runId, i, { status: "done", model: run.model, count: rows.length, costUsd: run.costUsd, ms: run.ms, fallback: run.usedFallback });
      return run.costUsd;
    } catch (e) {
      await setAgent(runId, i, { status: "failed", error: ((e as Error).message ?? "erro").slice(0, 300) });
      throw e;
    }
  }));
  const cost = results.reduce((s, r) => s + (r.status === "fulfilled" ? r.value : 0), 0);
  const ok = results.some((r) => r.status === "fulfilled");
  await sql`UPDATE review_runs SET status = ${ok ? "done" : "failed"}, cost_usd = ${cost}, finished_at = now() WHERE id = ${runId}`;
}

export async function reviewRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  // última rodada do nó + os comentários dela
  app.get("/manuscript/nodes/:id/review", async (req) => {
    const { id } = req.params as { id: string };
    await nodeOf(req.user.sub, id);
    await expireStale(id);
    const [run] = await sql`SELECT ${RUN_COLS} FROM review_runs WHERE node_id = ${id} ORDER BY created_at DESC LIMIT 1`;
    if (!run) return { run: null, comments: [] };
    // comentários de mudança na bíblia ficam visíveis até serem tratados, mesmo depois de rodadas novas
    const comments = await sql`SELECT ${COMMENT_COLS} FROM review_comments WHERE run_id = ${run.id}
      OR (node_id = ${id} AND status = 'open' AND (category = 'mudança na bíblia' OR agent_key = 'notes')) ORDER BY position, agent_key`;
    return { run, comments };
  });

  // quanto deve custar revisar este texto com cada agente (antes de rodar)
  app.get("/manuscript/nodes/:id/review/estimate", async (req) => {
    const { id } = req.params as { id: string };
    const n = await nodeOf(req.user.sub, id);
    const ctx = await loadReviewContext(n.project_id, id);
    const agents = [];
    for (const key of REVIEW_AGENTS) {
      const cfg = await agentConfig(n.project_id, key);
      const { tin, tout } = estimateTokens(key, ctx, authorBlock(cfg));
      const price = MODELS[cfg.model]?.price;
      agents.push({
        key, name: AGENT_BY_KEY.get(key)!.name, description: AGENT_BY_KEY.get(key)!.description,
        model: cfg.model, modelLabel: MODELS[cfg.model]?.label ?? cfg.model, enabled: cfg.enabled,
        estUsd: price ? (tin * price[0] + tout * price[1]) / 1_000_000 : null, tokensIn: tin,
      });
    }
    return { words: ctx.words, hasText: ctx.text.trim().length > 0, children: n.children, agents };
  });

  app.post("/manuscript/nodes/:id/review", async (req) => {
    const { id } = req.params as { id: string };
    const n = await nodeOf(req.user.sub, id);
    const b = z.object({ agents: z.array(z.enum(REVIEW_AGENTS)).min(1).max(REVIEW_AGENTS.length) }).parse(req.body);
    if (n.chars < 50) {
      throw httpError(400, n.children ? "Este capítulo não tem texto próprio: abra cada cena para revisar." : "Escreva um pouco antes de pedir revisão.");
    }
    if (n.chars > 120_000) throw httpError(400, "Texto longo demais para uma revisão só (mais de ~20 mil palavras). Divida em cenas.");
    await expireStale(id);
    const [busy] = await sql`SELECT id FROM review_runs WHERE node_id = ${id} AND status = 'running' LIMIT 1`;
    if (busy) throw httpError(409, "Já tem uma revisão rodando neste texto.");

    const agents = [...new Set(b.agents)];
    for (const k of agents) { const c = await agentConfig(n.project_id, k); if (!c.enabled) throw httpError(400, `O agente "${c.name}" está desligado na página Agentes.`); }
    const [run] = await sql`
      INSERT INTO review_runs (project_id, node_id, user_id, agents, word_count)
      VALUES (${n.project_id}, ${id}, ${req.user.sub}, ${sql.json(agents.map((key) => ({ key, status: "pending" })) as never)}, ${n.word_count})
      RETURNING ${RUN_COLS}`;
    // em segundo plano: a resposta volta já, a tela acompanha pelo GET
    void runReview(run.id as string, n.project_id, id, req.user.sub, agents).catch((e) => req.log.error({ err: e }, "review_failed"));
    return { run, comments: [] };
  });

  app.patch("/review/comments/:id", async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ status: z.enum(["open", "applied", "dismissed", "resolved"]) }).parse(req.body);
    const [c] = await sql`
      UPDATE review_comments rc SET status = ${b.status}, updated_at = now()
      FROM projects p WHERE rc.id = ${id} AND p.id = rc.project_id AND p.user_id = ${req.user.sub}
      RETURNING rc.id, rc.note_id`;
    if (!c) throw httpError(404, "comment_not_found");
    // aplicou uma proposta de nota: a nota está resolvida e as outras propostas dela saem da lista
    if (b.status === "applied" && c.note_id) {
      await sql`UPDATE manuscript_notes SET status = 'resolved', updated_at = now() WHERE id = ${c.note_id}`;
      await sql`UPDATE review_comments SET status = 'dismissed', updated_at = now() WHERE note_id = ${c.note_id} AND id <> ${id} AND status = 'open'`;
    }
    return { ok: true };
  });
}
