// Agentes que devolvem JSON: leitura tolerante e uma nova tentativa automática quando a resposta vem cortada ou fora do formato.
import { httpError } from "./guard";
import { runAgent, type AgentConfig } from "./agentRunner";

export const JSON_ONLY = "Responda SOMENTE com JSON válido, sem Markdown e sem texto fora do JSON.";

export function parseJson<T>(raw: string): T {
  let t = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  try { return JSON.parse(t) as T; } catch { throw httpError(422, "A IA não respondeu no formato esperado. Tente de novo."); }
}

type AgentMsgs = Parameters<typeof runAgent>[1];
type AgentMeta = Parameters<typeof runAgent>[2];

/** Chama o agente e garante JSON válido: se vier cortado (limite de tokens) ou fora do formato, tenta de novo uma vez,
 *  com mais espaço e pedindo concisão. O custo devolvido soma as duas chamadas. */
export async function runJsonAgent(cfg: AgentConfig, msgs: AgentMsgs, meta: AgentMeta) {
  const first = await runAgent(cfg, msgs, meta);
  try { parseJson(first.text); return first; } catch { /* nova tentativa abaixo */ }
  const max = meta.maxTokens ?? 4000;
  const cut = (first.tokensOut ?? 0) >= max * 0.95;
  const [sys, ...rest] = msgs;
  const again = [{ ...sys, content: `${sys.content}\n\nIMPORTANTE: a resposta anterior ${cut ? "ficou longa demais e foi cortada" : "não veio em JSON válido"}. Seja mais conciso e devolva SOMENTE o JSON completo e válido, sem texto antes ou depois.` }, ...rest] as AgentMsgs;
  const second = await runAgent(cfg, again, { ...meta, action: `${meta.action}_retry`, maxTokens: cut ? Math.min(max * 2, 32000) : max });
  return { ...second, costUsd: (first.costUsd ?? 0) + (second.costUsd ?? 0) };
}
