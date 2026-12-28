// Modo "Claude (chat)": escolher quem responde pela IA no mundo e acompanhar a fila de pedidos que esperam o chat.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError, requireProject } from "../lib/guard";
import { forgetProvider } from "../lib/handoff";

export async function handoffRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/projects/:pid/ai-provider", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const [p] = await sql`SELECT ai_provider FROM projects WHERE id = ${pid}`;
    return { provider: p?.ai_provider ?? "openrouter" };
  });

  app.put("/projects/:pid/ai-provider", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const { provider } = z.object({ provider: z.enum(["openrouter", "claude_chat"]) }).parse(req.body);
    await sql`UPDATE projects SET ai_provider = ${provider}, updated_at = now() WHERE id = ${pid}`;
    forgetProvider(pid);
    // ao voltar para o OpenRouter, os pedidos que esperavam o chat são cancelados (quem esperava recebe o aviso)
    if (provider === "openrouter") await sql`UPDATE ai_handoffs SET status = 'canceled', error = 'voltou para o OpenRouter' WHERE project_id = ${pid} AND status IN ('pending', 'claimed')`;
    return { provider };
  });

  app.get("/projects/:pid/handoffs", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const open = await sql`SELECT id, label, status, created_at AS "createdAt", claimed_at AS "claimedAt", expires_at AS "expiresAt"
      FROM ai_handoffs WHERE project_id = ${pid} AND status IN ('pending', 'claimed') AND expires_at > now() ORDER BY created_at`;
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM ai_handoffs WHERE project_id = ${pid} AND status = 'answered' AND answered_at > now() - interval '1 day'`;
    return { open, answeredToday: n };
  });

  app.post("/handoffs/:id/cancel", async (req) => {
    const { id } = req.params as { id: string };
    const [h] = await sql`SELECT h.id FROM ai_handoffs h JOIN projects p ON p.id = h.project_id WHERE h.id = ${id} AND p.user_id = ${req.user.sub}`;
    if (!h) throw httpError(404, "not_found");
    await sql`UPDATE ai_handoffs SET status = 'canceled', error = 'cancelado pelo autor' WHERE id = ${id} AND status IN ('pending', 'claimed')`;
    return { ok: true };
  });
}
