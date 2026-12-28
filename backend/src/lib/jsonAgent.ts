// Agentes que devolvem JSON: leitura tolerante e uma nova tentativa automática quando a resposta vem cortada ou fora do formato.
import { httpError } from "./guard";
import { runAgent, type AgentConfig } from "./agentRunner";

export const JSON_ONLY = "Responda SOMENTE com JSON válido, sem Markdown e sem texto fora do JSON.";

export function parseJson<T>(raw: string, opts: { repair?: boolean } = {}): T {
  let t = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  try { return JSON.parse(t) as T; } catch { if (opts.repair === false) throw httpError(422, "A IA não respondeu no formato esperado. Tente de novo."); }
  try { return JSON.parse(repairJson(t)) as T; } catch { throw httpError(422, "A IA não respondeu no formato esperado. Tente de novo."); }
}

/** Conserta os erros de formato mais comuns das IAs sem chamar a IA de novo:
 *  aspas sem escape dentro do texto ("ele disse "não""), quebras de linha cruas dentro de strings,
 *  vírgula sobrando antes de } ou ], e chaves/colchetes que ficaram abertos no fim. */
export function repairJson(src: string): string {
  let out = "";
  let inStr = false;
  const stack: string[] = [];
  const nextSig = (from: number) => { for (let k = from; k < src.length; k++) if (!/\s/.test(src[k])) return src[k]; return ""; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (ch === "\\") { out += ch + (src[i + 1] ?? ""); i++; continue; }
      if (ch === '"') {
        // só fecha a string se o que vem depois faz sentido em JSON; senão é uma aspa do texto
        const n = nextSig(i + 1);
        if (n === "" || n === "," || n === "}" || n === "]" || n === ":") { inStr = false; out += ch; }
        else out += '\\"';
        continue;
      }
      if (ch === "\n") { out += "\\n"; continue; }
      if (ch === "\r") continue;
      if (ch === "\t") { out += "\\t"; continue; }
      out += ch;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === "{" || ch === "[") stack.push(ch === "{" ? "}" : "]");
    else if (ch === "}" || ch === "]") stack.pop();
    else if (ch === ",") {
      const n = nextSig(i + 1);
      if (n === "}" || n === "]") continue; // vírgula sobrando
    }
    out += ch;
  }
  if (inStr) out += '"';
  out = out.replace(/,\s*$/, "");
  while (stack.length) out += stack.pop();
  return out;
}

type AgentMsgs = Parameters<typeof runAgent>[1];
type AgentMeta = Parameters<typeof runAgent>[2];

/** Chama o agente e garante JSON válido: se vier cortado (limite de tokens) ou fora do formato, tenta de novo uma vez,
 *  com mais espaço e pedindo concisão. O custo devolvido soma as duas chamadas. */
export async function runJsonAgent(cfg: AgentConfig, msgs: AgentMsgs, meta: AgentMeta) {
  const first = await runAgent(cfg, msgs, { ...meta, json: true });
  const max = meta.maxTokens ?? 4000;
  const cut = (first.tokensOut ?? 0) >= max * 0.95;
  // resposta cortada pelo limite não é consertada (fecharia o JSON com conteúdo faltando): pede de novo com mais espaço
  try { parseJson(first.text, { repair: !cut }); return first; } catch { console.warn(`[json] ${meta.action}: ${cut ? "resposta cortada" : "fora do formato mesmo após conserto"} (${first.text.length} caracteres)`); }
  const [sys, ...rest] = msgs;
  const again = [{ role: sys.role, content: `${sys.content}\n\nIMPORTANTE: a resposta anterior ${cut ? "ficou longa demais e foi cortada" : "não veio em JSON válido"}. Seja mais conciso e devolva SOMENTE o JSON completo e válido, sem texto antes ou depois.` }, ...rest] as AgentMsgs;
  const second = await runAgent(cfg, again, { ...meta, json: true, action: `${meta.action}_retry`, maxTokens: cut ? Math.min(max * 2, 32000) : max });
  return { ...second, costUsd: (first.costUsd ?? 0) + (second.costUsd ?? 0) };
}
