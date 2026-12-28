// Motor comum dos agentes: lê a configuração do agente no mundo (modelo, criatividade, instruções),
// junta o Guia de Estilo, chama o modelo (com o reserva se o principal falhar) e registra uso e custo.
import { providerFor, viaChat } from "./handoff";
import { sql } from "../db/raw";
import { AGENT_BY_KEY, MODELS } from "./agents";
import { chatCall, type ChatMsg } from "./openai";
import { httpError } from "./guard";
import { DIALOGUE_RULE, DIALOGUE_RULE_AGENTS } from "./dialogue";
import { activeRules, rulesBlock, RULE_AGENTS } from "./rules";
import { STYLE_AGENTS, styleBlock, activeBanned, activeSamples } from "./voice";

export interface AgentConfig {
  key: string; name: string; model: string; fallback: string | null;
  temperature: number; enabled: boolean; instructions: string; styleGuide: string; dialogueRule: boolean;
  learnedRules?: string;   // regras aprendidas com as correções do autor (só para os agentes de escrita e revisão de estilo)
  styleExtras?: string;    // expressões banidas e trechos-modelo do livro
}

export async function agentConfig(projectId: string, key: string): Promise<AgentConfig> {
  const def = AGENT_BY_KEY.get(key);
  if (!def) throw httpError(404, "agent_not_found");
  const [s] = await sql`SELECT model, temperature, enabled, instructions FROM agent_settings WHERE project_id = ${projectId} AND agent_key = ${key}`;
  const [p] = await sql`SELECT style_guide, dialogue_rule FROM projects WHERE id = ${projectId}`;
  return {
    key, name: def.name,
    model: (s?.model as string | null) || def.model,
    fallback: def.fallback ?? null,
    temperature: (s?.temperature as number | null) ?? def.temperature,
    enabled: s ? !!s.enabled : true,
    instructions: ((s?.instructions as string | null) ?? "").trim(),
    styleGuide: ((p?.style_guide as string | null) ?? "").trim(),
    dialogueRule: p ? p.dialogue_rule !== false : true,
    learnedRules: RULE_AGENTS.has(key) ? rulesBlock(await activeRules(projectId)) : "",
    styleExtras: STYLE_AGENTS.has(key) ? styleBlock(await activeBanned(projectId), await activeSamples(projectId)) : "",
  };
}

export interface AgentRun {
  text: string; model: string; usedFallback: boolean;
  tokensIn: number; tokensOut: number; costUsd: number; ms: number;
}

function estimateCost(model: string, tin: number, tout: number) {
  const p = MODELS[model]?.price;
  return p ? (tin * p[0] + tout * p[1]) / 1_000_000 : 0;
}

/** Bloco de sistema comum: Guia de Estilo do mundo + instruções extras que o autor deu ao agente. */
export function authorBlock(cfg: AgentConfig) {
  const parts: string[] = [];
  if (cfg.styleGuide) parts.push(`## Guia de Estilo do autor (siga sempre)\n${cfg.styleGuide}`);
  if (cfg.dialogueRule && DIALOGUE_RULE_AGENTS.has(cfg.key)) parts.push(`## Regra de diálogo (siga sempre)\n${DIALOGUE_RULE}`);
  if (cfg.learnedRules) parts.push(cfg.learnedRules);
  if (cfg.styleExtras) parts.push(cfg.styleExtras);
  if (cfg.instructions) parts.push(`## Instruções extras do autor para você\n${cfg.instructions}`);
  return parts.join("\n\n");
}

export async function runAgent(
  cfg: AgentConfig,
  messages: ChatMsg[],
  meta: { projectId: string; userId?: string; action?: string; maxTokens?: number; json?: boolean },
): Promise<AgentRun> {
  if (!cfg.enabled) throw httpError(400, "agent_disabled");
  if ((await providerFor(meta.projectId)) === "claude_chat") {
    const t0 = Date.now();
    try {
      const text = await viaChat({ projectId: meta.projectId, userId: meta.userId, agentKey: cfg.key, action: meta.action }, messages, { maxTokens: meta.maxTokens, json: meta.json });
      if (!text.trim()) throw httpError(422, "O Claude entregou uma resposta vazia. Clique em Tentar de novo.");
      const ms = Date.now() - t0;
      await logRun(meta, cfg.key, "claude-chat", 0, 0, 0, true, ms);
      return { text, model: "claude-chat", usedFallback: false, tokensIn: 0, tokensOut: 0, costUsd: 0, ms };
    } catch (e) {
      await logRun(meta, cfg.key, "claude-chat", 0, 0, 0, false, Date.now() - t0, (e as Error).message);
      throw e;
    }
  }
  const tries = [cfg.model, ...(cfg.fallback && cfg.fallback !== cfg.model ? [cfg.fallback] : [])];
  let lastErr: unknown = null;
  let waits = 0;
  for (let i = 0; i < tries.length; i++) {
    const model = tries[i];
    const t0 = Date.now();
    try {
      const r = await chatCall(messages, { model, temperature: cfg.temperature, maxTokens: meta.maxTokens });
      const ms = Date.now() - t0;
      const costUsd = r.cost ?? estimateCost(model, r.tokensIn, r.tokensOut);
      await logRun(meta, cfg.key, model, r.tokensIn, r.tokensOut, costUsd, true, ms, undefined, r);
      return { text: r.text, model, usedFallback: i > 0, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costUsd, ms };
    } catch (e) {
      lastErr = e;
      // sem chave configurada não adianta tentar o reserva
      if ((e as Error).message === "ai_not_configured") throw e;
      await logRun(meta, cfg.key, model, 0, 0, 0, false, Date.now() - t0, (e as Error).message);
      // crédito reservado por outra resposta em andamento (ou limite de ritmo): espera e tenta o mesmo modelo de novo
      if (isBusyCredit((e as Error).message) && waits < 2) {
        await new Promise((r) => setTimeout(r, BUSY_WAIT_MS[waits++]));
        i--;
        continue;
      }
      // sem crédito de verdade o modelo reserva também falharia
      if (isNoCredit((e as Error).message)) break;
    }
  }
  const msg = (lastErr as Error)?.message ?? "erro";
  if (isBusyCredit(msg)) throw httpError(402, "O OpenRouter recusou o pedido porque o saldo não cobre outra resposta da IA que estava em andamento. Espere alguns segundos e clique em Tentar de novo. Se continuar, adicione créditos no OpenRouter.");
  if (isNoCredit(msg)) throw httpError(402, "Os créditos do OpenRouter acabaram. Adicione créditos em openrouter.ai (Settings > Credits) e clique em Tentar de novo. Nada do que você fez foi perdido.");
  throw httpError(502, `ai_failed: ${msg.slice(0, 300)}`);
}

const BUSY_WAIT_MS = (process.env.AI_BUSY_WAIT_MS ?? "8000,20000").split(",").map(Number);
const isBusyCredit = (m: string) => /openai_chat_(402|429)/.test(m) && /in_flight|in-flight|rate.?limit/i.test(m);
const isNoCredit = (m: string) => /openai_chat_402/.test(m) && !isBusyCredit(m);

async function logRun(
  meta: { projectId: string; userId?: string; action?: string },
  key: string, model: string, tin: number, tout: number, cost: number, ok: boolean, ms: number, error?: string,
  usage?: { cachedTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number },
) {
  try {
    await sql`
      INSERT INTO ai_runs (project_id, user_id, agent_key, action, model, tokens_in, tokens_out, cost_usd, ok, ms, error, cached_tokens, cache_write_tokens, reasoning_tokens)
      VALUES (${meta.projectId}, ${meta.userId ?? null}, ${key}, ${meta.action ?? null}, ${model}, ${tin}, ${tout}, ${cost}, ${ok}, ${ms}, ${error?.slice(0, 500) ?? null},
        ${usage?.cachedTokens ?? null}, ${usage?.cacheWriteTokens ?? null}, ${usage?.reasoningTokens ?? null})`;
  } catch { /* registro de uso nunca derruba a chamada */ }
}
