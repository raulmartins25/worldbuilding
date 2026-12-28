// Comentários no Manuscrito, no estilo Google Docs: o autor seleciona um trecho e comenta; cada comentário é uma
// conversa (autor ↔ IA) presa ao trecho. "Analisar com IA" faz a IA responder no próprio comentário, com propostas
// que o autor aplica no texto. "Analisar todos" responde de uma vez os comentários que ainda não têm resposta.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError } from "../lib/guard";
import { agentConfig, authorBlock } from "../lib/agentRunner";
import { runJsonAgent } from "../lib/jsonAgent";
import { loadReviewContext, anchorQuote, normMap } from "../lib/review";
import { notesPrompt, parseNotes, threadPrompt, parseThreadReply, type NoteRow, type ThreadMsg, type NoteProposal } from "../lib/notes";

const MAX_BATCH = 12;
const MSG_COLS = sql`id, note_id AS "noteId", role, text, proposals, created_at AS "createdAt"`;

async function ownNode(userId: string, nodeId: string) {
  const [n] = await sql`
    SELECT n.id, n.project_id, coalesce(n.body_text, '') AS text,
           (SELECT count(*)::int FROM manuscript_nodes c WHERE c.parent_id = n.id) AS children
    FROM manuscript_nodes n JOIN projects p ON p.id = n.project_id WHERE n.id = ${nodeId} AND p.user_id = ${userId}`;
  if (!n) throw httpError(404, "node_not_found");
  return n as { id: string; project_id: string; text: string; children: number };
}

async function ownNote(userId: string, noteId: string) {
  const [n] = await sql`
    SELECT mn.id, mn.project_id, mn.node_id, mn.quote, mn.note, mn.status FROM manuscript_notes mn
    JOIN projects p ON p.id = mn.project_id WHERE mn.id = ${noteId} AND p.user_id = ${userId}`;
  if (!n) throw httpError(404, "note_not_found");
  return n as { id: string; project_id: string; node_id: string; quote: string; note: string; status: string };
}

/** Comentários do nó com as conversas. */
async function listNotes(nodeId: string, withResolved: boolean) {
  const notes = await sql`
    SELECT id, node_id AS "nodeId", quote, note, position, status, created_at AS "createdAt" FROM manuscript_notes
    WHERE node_id = ${nodeId} ${withResolved ? sql`` : sql`AND status <> 'resolved'`} ORDER BY position, created_at`;
  if (!notes.length) return [];
  const msgs = await sql`SELECT ${MSG_COLS} FROM manuscript_note_messages WHERE note_id IN ${sql(notes.map((n) => n.id as string))} ORDER BY created_at`;
  return notes.map((n) => ({ ...n, messages: msgs.filter((m) => m.noteId === n.id) }));
}

async function oneNote(noteId: string) {
  const [n] = await sql`SELECT id, node_id AS "nodeId", quote, note, position, status, created_at AS "createdAt" FROM manuscript_notes WHERE id = ${noteId}`;
  const messages = await sql`SELECT ${MSG_COLS} FROM manuscript_note_messages WHERE note_id = ${noteId} ORDER BY created_at`;
  return { ...n, messages };
}

function checkText(text: string, children: number) {
  if (text.length < 50) throw httpError(400, children ? "Este capítulo não tem texto próprio: abra a cena onde está o trecho." : "Escreva um pouco antes de pedir a análise.");
  if (text.length > 120_000) throw httpError(400, "Texto longo demais para analisar de uma vez (mais de ~20 mil palavras). Divida em cenas.");
}

export async function notesRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/manuscript/nodes/:id/notes", async (req) => {
    const { id } = req.params as { id: string };
    await ownNode(req.user.sub, id);
    return { notes: await listNotes(id, (req.query as { all?: string }).all === "1") };
  });

  // novo comentário num trecho
  app.post("/manuscript/nodes/:id/notes", async (req) => {
    const { id } = req.params as { id: string };
    const n = await ownNode(req.user.sub, id);
    // position: onde o trecho está no editor (escolhe a ocorrência certa quando o mesmo texto se repete no capítulo)
    const b = z.object({ quote: z.string().trim().min(2).max(3000), note: z.string().trim().min(1).max(2000), position: z.number().int().min(0).optional() }).parse(req.body);
    const a = anchorQuote(n.text, normMap(n.text), b.quote);
    const [note] = await sql`
      INSERT INTO manuscript_notes (project_id, node_id, user_id, quote, note, position)
      VALUES (${n.project_id}, ${id}, ${req.user.sub}, ${a?.quote ?? b.quote}, ${b.note}, ${b.position ?? a?.position ?? 1_000_000_000}) RETURNING id`;
    await sql`INSERT INTO manuscript_note_messages (note_id, role, text) VALUES (${note.id}, 'author', ${b.note})`;
    return { note: await oneNote(note.id as string) };
  });

  // resposta do autor no comentário
  app.post("/notes/:id/messages", async (req) => {
    const { id } = req.params as { id: string };
    const n = await ownNote(req.user.sub, id);
    const b = z.object({ text: z.string().trim().min(1).max(2000) }).parse(req.body);
    await sql`INSERT INTO manuscript_note_messages (note_id, role, text) VALUES (${n.id}, 'author', ${b.text})`;
    await sql`UPDATE manuscript_notes SET status = 'open', updated_at = now() WHERE id = ${n.id}`;
    return { note: await oneNote(n.id) };
  });

  // "Analisar com IA": a IA responde a conversa do comentário
  app.post("/notes/:id/ai", async (req) => {
    const { id } = req.params as { id: string };
    const n = await ownNote(req.user.sub, id);
    const node = await ownNode(req.user.sub, n.node_id);
    checkText(node.text, node.children);
    const cfg = await agentConfig(n.project_id, "analyst");
    if (!cfg.enabled) throw httpError(400, `O agente "${cfg.name}" está desligado na página Agentes.`);
    const ctx = await loadReviewContext(n.project_id, n.node_id);
    const thread = (await sql`SELECT role, text, proposals FROM manuscript_note_messages WHERE note_id = ${n.id} ORDER BY created_at`) as unknown as ThreadMsg[];
    const r = await runJsonAgent(cfg, threadPrompt(ctx, n.quote, thread, authorBlock(cfg)), { projectId: n.project_id, userId: req.user.sub, action: "note_reply", maxTokens: 6000 });
    const out = parseThreadReply(r.text);
    if (!out.resposta && !out.propostas.length) throw httpError(422, "A IA respondeu vazio. Tente de novo.");
    const props = out.propostas.map((p) => ({ ...p, texto: p.texto === n.quote ? "" : p.texto, applied: false }));
    await sql`INSERT INTO manuscript_note_messages (note_id, role, text, proposals, model, cost_usd)
      VALUES (${n.id}, 'ai', ${out.resposta}, ${sql.json(props as never)}, ${r.model}, ${r.costUsd})`;
    await sql`UPDATE manuscript_notes SET status = 'analyzed', updated_at = now() WHERE id = ${n.id}`;
    return { note: await oneNote(n.id), costUsd: r.costUsd };
  });

  // o autor aplicou uma proposta no texto: o comentário passa a apontar para o trecho novo
  app.post("/notes/:id/apply", async (req) => {
    const { id } = req.params as { id: string };
    const n = await ownNote(req.user.sub, id);
    const b = z.object({ messageId: z.string().uuid(), index: z.number().int().min(0).max(5), quote: z.string().trim().min(1).max(4000) }).parse(req.body);
    const [m] = await sql`SELECT proposals FROM manuscript_note_messages WHERE id = ${b.messageId} AND note_id = ${n.id} AND role = 'ai'`;
    if (!m) throw httpError(404, "message_not_found");
    const props = (m.proposals as NoteProposal[]).map((p, i) => (i === b.index ? { ...p, applied: true } : p));
    await sql`UPDATE manuscript_note_messages SET proposals = ${sql.json(props as never)} WHERE id = ${b.messageId}`;
    await sql`UPDATE manuscript_notes SET quote = ${b.quote}, updated_at = now() WHERE id = ${n.id}`;
    return { note: await oneNote(n.id) };
  });

  app.patch("/notes/:id", async (req) => {
    const { id } = req.params as { id: string };
    const n = await ownNote(req.user.sub, id);
    const b = z.object({ status: z.enum(["open", "analyzed", "resolved"]).optional(), note: z.string().trim().min(1).max(2000).optional() }).parse(req.body);
    await sql`UPDATE manuscript_notes SET status = coalesce(${b.status ?? null}, status), note = coalesce(${b.note ?? null}, note), updated_at = now() WHERE id = ${n.id}`;
    if (b.note) await sql`UPDATE manuscript_note_messages SET text = ${b.note} WHERE id = (SELECT id FROM manuscript_note_messages WHERE note_id = ${n.id} ORDER BY created_at LIMIT 1)`;
    return { note: await oneNote(n.id) };
  });

  app.delete("/notes/:id", async (req) => {
    const { id } = req.params as { id: string };
    const n = await ownNote(req.user.sub, id);
    await sql`DELETE FROM manuscript_notes WHERE id = ${n.id}`;
    return { ok: true };
  });

  // "Analisar todos com IA": responde de uma vez os comentários abertos que ainda não têm resposta da IA
  app.post("/manuscript/nodes/:id/notes/analyze", async (req) => {
    const { id } = req.params as { id: string };
    const node = await ownNode(req.user.sub, id);
    checkText(node.text, node.children);
    const notes = (await sql`
      SELECT mn.id, mn.quote, mn.note FROM manuscript_notes mn
      WHERE mn.node_id = ${id} AND mn.status = 'open'
        AND NOT EXISTS (SELECT 1 FROM manuscript_note_messages m WHERE m.note_id = mn.id AND m.role = 'ai')
      ORDER BY mn.position, mn.created_at LIMIT ${MAX_BATCH}`) as unknown as NoteRow[];
    if (!notes.length) throw httpError(400, "Nenhum comentário novo para analisar.");
    const cfg = await agentConfig(node.project_id, "analyst");
    if (!cfg.enabled) throw httpError(400, `O agente "${cfg.name}" está desligado na página Agentes.`);
    const ctx = await loadReviewContext(node.project_id, id);
    const r = await runJsonAgent(cfg, notesPrompt(ctx, notes, authorBlock(cfg)), { projectId: node.project_id, userId: req.user.sub, action: "notes_analyze", maxTokens: 12000 });
    const items = parseNotes(r.text, notes.length);
    const share = items.length ? r.costUsd / items.length : 0;
    for (const it of items) {
      const n = notes[it.nota - 1];
      const props = it.propostas.map((p) => ({ ...p, texto: p.texto === n.quote ? "" : p.texto, applied: false }));
      await sql`INSERT INTO manuscript_note_messages (note_id, role, text, proposals, model, cost_usd)
        VALUES (${n.id}, 'ai', ${it.analise}, ${sql.json(props as never)}, ${r.model}, ${share})`;
      await sql`UPDATE manuscript_notes SET status = 'analyzed', updated_at = now() WHERE id = ${n.id}`;
    }
    return { notes: await listNotes(id, false), answered: items.length, costUsd: r.costUsd };
  });
}
