// Configuração dos agentes de IA por mundo + Guia de Estilo.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError, requireProject } from "../lib/guard";
import { AGENTS, AGENT_BY_KEY, MODELS } from "../lib/agents";
import { DIALOGUE_RULE } from "../lib/dialogue";

const MODEL_ID = /^[a-z0-9][\w.-]*\/[\w.:-]+$/i;

export async function agentRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/projects/:pid/agents", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const rows = await sql`SELECT agent_key, model, temperature, enabled, instructions FROM agent_settings WHERE project_id = ${pid}`;
    const saved = new Map(rows.map((r) => [r.agent_key as string, r]));
    const [p] = await sql`SELECT style_guide, dialogue_rule FROM projects WHERE id = ${pid}`;
    const agents = AGENTS.map((a) => {
      const s = saved.get(a.key);
      return {
        key: a.key, name: a.name, group: a.group, description: a.description, phase: a.phase,
        presets: a.presets ?? [], defaultModel: a.model, fallback: a.fallback ?? null, defaultTemperature: a.temperature,
        model: (s?.model as string | null) || a.model,
        customModel: !!s?.model,
        temperature: (s?.temperature as number | null) ?? a.temperature,
        enabled: s ? !!s.enabled : true,
        instructions: (s?.instructions as string | null) ?? "",
      };
    });
    return { agents, models: Object.values(MODELS), styleGuide: (p?.style_guide as string | null) ?? "", dialogueRule: p?.dialogue_rule !== false, dialogueRuleText: DIALOGUE_RULE };
  });

  // model/temperature = null → volta ao padrão
  app.put("/projects/:pid/agents/:key", async (req) => {
    const { pid, key } = req.params as { pid: string; key: string };
    await requireProject(req.user.sub, pid);
    if (!AGENT_BY_KEY.has(key)) throw httpError(404, "agent_not_found");
    const b = z.object({
      model: z.string().max(120).regex(MODEL_ID, "id de modelo inválido (formato: empresa/modelo)").nullable().optional(),
      temperature: z.number().min(0).max(2).nullable().optional(),
      enabled: z.boolean().optional(),
      instructions: z.string().max(8000).nullable().optional(),
    }).parse(req.body);
    const [cur] = await sql`SELECT model, temperature, enabled, instructions FROM agent_settings WHERE project_id = ${pid} AND agent_key = ${key}`;
    const next = {
      model: b.model !== undefined ? b.model : (cur?.model ?? null),
      temperature: b.temperature !== undefined ? b.temperature : (cur?.temperature ?? null),
      enabled: b.enabled ?? (cur ? cur.enabled : true),
      instructions: b.instructions !== undefined ? b.instructions : (cur?.instructions ?? null),
    };
    if (next.model === AGENT_BY_KEY.get(key)!.model) next.model = null; // escolher o padrão = sem personalização
    await sql`
      INSERT INTO agent_settings (project_id, agent_key, model, temperature, enabled, instructions, updated_at)
      VALUES (${pid}, ${key}, ${next.model}, ${next.temperature}, ${next.enabled}, ${next.instructions}, now())
      ON CONFLICT (project_id, agent_key) DO UPDATE SET model = EXCLUDED.model, temperature = EXCLUDED.temperature,
        enabled = EXCLUDED.enabled, instructions = EXCLUDED.instructions, updated_at = now()`;
    return { ok: true };
  });

  // regra "Diálogos sem eco" ligada/desligada neste mundo
  app.put("/projects/:pid/dialogue-rule", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    await sql`UPDATE projects SET dialogue_rule = ${enabled} WHERE id = ${pid}`;
    return { ok: true, enabled };
  });

  app.put("/projects/:pid/style-guide", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const { text } = z.object({ text: z.string().max(20000) }).parse(req.body);
    await sql`UPDATE projects SET style_guide = ${text} WHERE id = ${pid}`;
    return { ok: true };
  });
}
