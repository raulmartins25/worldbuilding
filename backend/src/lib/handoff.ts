// Modo "Claude (chat)": cada pedido de IA vira uma linha em ai_handoffs. O chat do Claude, com o conector do Loregrid,
// pega o pedido (ferramenta claude_pegar), responde como aquele agente (claude_responder) e esta função devolve a resposta
// para quem pediu — o resto do app (validação, gravação, próximos passos) segue igual ao OpenRouter.
import { sql } from "../db/raw";
import { httpError } from "./guard";
import { AGENT_BY_KEY } from "./agents";

export type Provider = "openrouter" | "claude_chat";
const cache = new Map<string, { v: Provider; at: number }>();

export async function providerFor(projectId?: string | null): Promise<Provider> {
  if (!projectId) return "openrouter";
  const c = cache.get(projectId);
  if (c && Date.now() - c.at < 5000) return c.v;
  const [p] = await sql`SELECT ai_provider FROM projects WHERE id = ${projectId}`;
  const v: Provider = p?.ai_provider === "claude_chat" ? "claude_chat" : "openrouter";
  cache.set(projectId, { v, at: Date.now() });
  return v;
}
export function forgetProvider(projectId: string) { cache.delete(projectId); }

const ACTION: Record<string, string> = {
  studio_turn: "turno da conversa", studio_turn_vazia: "turno da conversa (de novo, a anterior veio vazia)", studio_summary: "resumo da conversa",
  studio_samples: "amostras de estilo", studio_names: "sugestão de nomes", outline_arc: "arco do livro", outline_chapters: "lista de capítulos",
  outline_scenes: "roteiro das cenas", outline_casting: "sugestões de elenco", plan: "plano do capítulo", write: "escrita de uma cena", edit: "edição do capítulo",
  review: "revisão", draft_review: "revisão do rascunho", summary: "resumo do capítulo", archive: "arquivo de continuidade", impact: "impacto de uma mudança",
  rewrite: "reescrever o trecho", expand: "expandir o trecho", shorten: "encurtar o trecho", variants: "3 versões do trecho", fix: "corrigir o português",
  sensory: "deixar o trecho mais vívido", dialogue: "melhorar o diálogo", custom: "pedido livre sobre o trecho", continue: "continuar o texto daqui",
  rewrite_check: "separar as anotações que dependem de uma decisão do autor", vocab_suggest: "palavras que não existem neste mundo",
  universo: "assistente do Universo", entrevista: "entrevista com o personagem",
  rules_learn: "aprender regra com a correção", rules_formulate: "formular regra", note_reply: "resposta a um comentário", notes_analyze: "análise dos comentários",
};
export function handoffLabel(agentKey: string, action: string) {
  const agent = AGENT_BY_KEY.get(agentKey)?.name ?? (agentKey || "Loregrid");
  const base = action.replace(/_retry$/, "");
  const a = (ACTION[base] ? ACTION[base] + (base !== action ? " (de novo: a anterior veio fora do formato)" : "") : null) ?? (action.startsWith("studio_materialize_") ? `fichas e guia da fase ${action.slice(19)}` : action.replace(/_/g, " "));
  return `${agent} — ${a}`;
}

const WAIT_MS = Number(process.env.HANDOFF_WAIT_MIN ?? 60) * 60_000;
const POLL_MS = Number(process.env.HANDOFF_POLL_MS ?? 1500);

/** Deixa o pedido na fila e espera a resposta do chat. */
export async function viaChat(
  meta: { projectId: string; userId?: string | null; agentKey?: string; action?: string },
  messages: { role: string; content: string }[],
  opts: { json?: boolean; maxTokens?: number } = {},
): Promise<string> {
  const msgs = messages.map((m) => ({ role: m.role, content: String(m.content ?? "") }));
  const label = handoffLabel(meta.agentKey ?? "", meta.action ?? "");
  const [h] = await sql`INSERT INTO ai_handoffs (project_id, user_id, agent_key, action, label, messages, json, max_tokens, expires_at)
    VALUES (${meta.projectId}, ${meta.userId ?? null}, ${meta.agentKey ?? ""}, ${meta.action ?? ""}, ${label}, ${sql.json(msgs as never)}, ${!!opts.json},
      ${opts.maxTokens ?? null}, ${new Date(Date.now() + WAIT_MS)}) RETURNING id`;
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const [row] = await sql`SELECT status, answer, error FROM ai_handoffs WHERE id = ${h.id}`;
    if (!row) throw httpError(409, "O pedido ao Claude sumiu da fila.");
    if (row.status === "answered") return String(row.answer ?? "");
    if (row.status === "canceled") throw httpError(409, "Pedido ao Claude cancelado. Clique em Tentar de novo quando quiser.");
    if (row.status === "expired") throw httpError(408, "O pedido ao Claude expirou sem resposta. Clique em Tentar de novo.");
    if (Date.now() > deadline) {
      await sql`UPDATE ai_handoffs SET status = 'expired', error = 'sem resposta a tempo' WHERE id = ${h.id} AND status IN ('pending', 'claimed')`;
      throw httpError(408, "O Claude não respondeu em 60 minutos. Abra o chat do Claude, diga \"continua\" e clique em Tentar de novo.");
    }
  }
}

/** Na subida do servidor, ninguém mais espera os pedidos antigos: marca como expirados. */
export async function expireOrphanHandoffs() {
  try { await sql`UPDATE ai_handoffs SET status = 'expired', error = 'o servidor reiniciou' WHERE status IN ('pending', 'claimed')`; } catch { /* tabela ainda não existe */ }
}

/** Igual a noOpenHandoff, mas com a coluna do projeto da própria tabela (ex.: "chapter_jobs.project_id"). */
export const noOpenHandoffCol = (column: string, action?: string) =>
  sql`NOT EXISTS (SELECT 1 FROM ai_handoffs h WHERE h.project_id = ${sql(column)} AND h.status IN ('pending', 'claimed') AND h.expires_at > now()
    ${action ? sql`AND h.action LIKE ${action}` : sql``})`;

/** Trecho SQL: "não há pedido esperando o chat neste projeto" (para não marcar como travada uma tarefa que só espera o Claude). */
export const noOpenHandoff = (projectId: unknown, action?: string) =>
  sql`NOT EXISTS (SELECT 1 FROM ai_handoffs h WHERE h.project_id = ${projectId as string} AND h.status IN ('pending', 'claimed') AND h.expires_at > now()
    ${action ? sql`AND h.action LIKE ${action}` : sql``})`;
