// Notas do autor para a IA no Manuscrito: marcar um trecho, escrever o que incomoda e pedir "Analisar com IA".
// A análise roda em segundo plano e vira uma rodada da Sala de Revisão (agente "notes"), com propostas aplicáveis no texto.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError } from "../lib/guard";
import { agentConfig, authorBlock } from "../lib/agentRunner";
import { runJsonAgent } from "../lib/jsonAgent";
import { loadReviewContext, anchorQuote, normMap } from "../lib/review";
import { notesPrompt, parseNotes, type NoteRow } from "../lib/notes";

const NOTE_COLS = sql`id, node_id AS "nodeId", quote, note, position, status, created_at AS "createdAt"`;
const RUN_COLS = sql`id, status, agents, word_count AS "wordCount", cost_usd::float AS "costUsd", created_at AS "createdAt", finished_at AS "finishedAt"`;
const MAX_NOTES = 12; // por análise: mais que isso a resposta fica rasa

async function ownNode(userId: string, nodeId: string) {
  const [n] = await sql`
    SELECT n.id, n.project_id, n.word_count, coalesce(n.body_text, '') AS text,
           (SELECT count(*)::int FROM manuscript_nodes c WHERE c.parent_id = n.id) AS children
    FROM manuscript_nodes n JOIN projects p ON p.id = n.project_id WHERE n.id = ${nodeId} AND p.user_id = ${userId}`;
  if (!n) throw httpError(404, "node_not_found");
  return n as { id: string; project_id: string; word_count: number; text: string; children: number };
}

async function runNotes(runId: string, projectId: string, nodeId: string, userId: string, notes: NoteRow[]) {
  const fail = async (msg: string) => {
    await sql`UPDATE review_runs SET status = 'failed', finished_at = now(),
      agents = ${sql.json([{ key: "notes", status: "failed", error: msg.slice(0, 300) }] as never)} WHERE id = ${runId}`;
  };
  try {
    const ctx = await loadReviewContext(projectId, nodeId);
    const cfg = await agentConfig(projectId, "analyst");
    await sql`UPDATE review_runs SET agents = ${sql.json([{ key: "notes", status: "running", model: cfg.model }] as never)} WHERE id = ${runId}`;
    const r = await runJsonAgent(cfg, notesPrompt(ctx, notes, authorBlock(cfg)), { projectId, userId, action: "notes_analyze", maxTokens: 12000 });
    const items = parseNotes(r.text, notes.length);
    const norm = normMap(ctx.text);
    const rows: Record<string, unknown>[] = [];
    for (const it of items) {
      const n = notes[it.nota - 1];
      const a = anchorQuote(ctx.text, norm, n.quote);
      const base = {
        run_id: runId, project_id: projectId, node_id: nodeId, agent_key: "notes", severity: "media", category: "nota do autor",
        quote: a?.quote ?? n.quote.slice(0, 500), anchored: !!a, position: a?.position ?? 1_000_000_000, note_id: n.id,
      };
      const head = `Sua nota: “${n.note.slice(0, 300)}”\n\n${it.analise}`;
      if (!it.propostas.length) { rows.push({ ...base, message: head.slice(0, 2000), suggestion: null }); continue; }
      it.propostas.forEach((p, k) => {
        const line = `${it.propostas.length > 1 ? `Proposta ${k + 1}` : "Proposta"}${p.titulo ? ` — ${p.titulo}` : ""}${p.explicacao ? `: ${p.explicacao}` : ""}`;
        rows.push({
          ...base, position: (base.position as number) + k, // mantém as propostas da mesma nota juntas e em ordem
          message: (k === 0 ? `${head}\n\n${line}` : line).slice(0, 2000),
          suggestion: p.texto && a && p.texto !== a.quote ? p.texto : null,
        });
      });
    }
    if (rows.length) await sql`INSERT INTO review_comments ${sql(rows as never)}`;
    const answered = items.map((it) => notes[it.nota - 1].id);
    if (answered.length) await sql`UPDATE manuscript_notes SET status = 'analyzed', updated_at = now() WHERE id IN ${sql(answered)} AND status = 'open'`;
    await sql`UPDATE review_runs SET status = 'done', cost_usd = ${r.costUsd}, finished_at = now(),
      agents = ${sql.json([{ key: "notes", status: "done", model: r.model, count: rows.length, costUsd: r.costUsd, ms: r.ms, fallback: r.usedFallback }] as never)}
      WHERE id = ${runId}`;
  } catch (e) {
    await fail((e as Error).message ?? "erro");
    throw e;
  }
}

export async function notesRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/manuscript/nodes/:id/notes", async (req) => {
    const { id } = req.params as { id: string };
    await ownNode(req.user.sub, id);
    const notes = await sql`SELECT ${NOTE_COLS} FROM manuscript_notes WHERE node_id = ${id} AND status <> 'resolved' ORDER BY position, created_at`;
    return { notes };
  });

  app.post("/manuscript/nodes/:id/notes", async (req) => {
    const { id } = req.params as { id: string };
    const n = await ownNode(req.user.sub, id);
    const b = z.object({ quote: z.string().trim().min(2).max(3000), note: z.string().trim().min(1).max(2000) }).parse(req.body);
    const a = anchorQuote(n.text, normMap(n.text), b.quote);
    const [note] = await sql`
      INSERT INTO manuscript_notes (project_id, node_id, user_id, quote, note, position)
      VALUES (${n.project_id}, ${id}, ${req.user.sub}, ${a?.quote ?? b.quote}, ${b.note}, ${a?.position ?? 1_000_000_000})
      RETURNING ${NOTE_COLS}`;
    return { note };
  });

  app.patch("/notes/:id", async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ note: z.string().trim().min(1).max(2000).optional(), status: z.enum(["open", "analyzed", "resolved"]).optional() }).parse(req.body);
    const [note] = await sql`
      UPDATE manuscript_notes mn SET note = coalesce(${b.note ?? null}, mn.note), status = coalesce(${b.status ?? null}, mn.status), updated_at = now()
      FROM projects p WHERE mn.id = ${id} AND p.id = mn.project_id AND p.user_id = ${req.user.sub}
      RETURNING mn.id, mn.node_id AS "nodeId", mn.quote, mn.note, mn.position, mn.status, mn.created_at AS "createdAt"`;
    if (!note) throw httpError(404, "note_not_found");
    return { note };
  });

  app.delete("/notes/:id", async (req) => {
    const { id } = req.params as { id: string };
    const [note] = await sql`
      DELETE FROM manuscript_notes mn USING projects p WHERE mn.id = ${id} AND p.id = mn.project_id AND p.user_id = ${req.user.sub} RETURNING mn.id`;
    if (!note) throw httpError(404, "note_not_found");
    return { ok: true };
  });

  // "Analisar com IA": as notas escolhidas (ou todas ainda não analisadas) viram uma rodada da Sala de Revisão
  app.post("/manuscript/nodes/:id/notes/analyze", async (req) => {
    const { id } = req.params as { id: string };
    const n = await ownNode(req.user.sub, id);
    const b = z.object({ ids: z.array(z.string().uuid()).max(MAX_NOTES).optional() }).parse(req.body ?? {});
    if (n.text.length < 50) throw httpError(400, n.children ? "Este capítulo não tem texto próprio: abra a cena onde está o trecho." : "Escreva um pouco antes de pedir a análise.");
    if (n.text.length > 120_000) throw httpError(400, "Texto longo demais para analisar de uma vez (mais de ~20 mil palavras). Divida em cenas.");
    const notes = (b.ids?.length
      ? await sql`SELECT id, quote, note FROM manuscript_notes WHERE node_id = ${id} AND id IN ${sql(b.ids)} AND status <> 'resolved' ORDER BY position, created_at`
      : await sql`SELECT id, quote, note FROM manuscript_notes WHERE node_id = ${id} AND status = 'open' ORDER BY position, created_at LIMIT ${MAX_NOTES}`) as unknown as NoteRow[];
    if (!notes.length) throw httpError(400, "Nenhuma nota nova para analisar. Selecione um trecho e escolha \"Nota para a IA\".");
    const cfg = await agentConfig(n.project_id, "analyst");
    if (!cfg.enabled) throw httpError(400, `O agente "${cfg.name}" está desligado na página Agentes.`);
    const [busy] = await sql`SELECT id FROM review_runs WHERE node_id = ${id} AND status = 'running' AND created_at > now() - interval '20 minutes' LIMIT 1`;
    if (busy) throw httpError(409, "Já tem uma análise ou revisão rodando neste texto. Espere terminar.");
    const [run] = await sql`
      INSERT INTO review_runs (project_id, node_id, user_id, agents, word_count)
      VALUES (${n.project_id}, ${id}, ${req.user.sub}, ${sql.json([{ key: "notes", status: "pending" }] as never)}, ${n.word_count})
      RETURNING ${RUN_COLS}`;
    void runNotes(run.id as string, n.project_id, id, req.user.sub, notes).catch((e) => req.log.error({ err: e }, "notes_failed"));
    return { run, count: notes.length };
  });
}
