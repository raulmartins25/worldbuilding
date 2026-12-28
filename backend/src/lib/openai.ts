// Cliente de IA mínimo via fetch (sem SDK), usando o OpenRouter (API compatível com OpenAI).
// Chave: OPENROUTER_API_KEY (ou OPEN_ROUTER_KEY / OPENAI_API_KEY, aceitas como alternativa).
// Modelos e URL base podem ser trocados por env sem mexer no código.
import { providerFor, viaChat } from "./handoff";
const EMBED_MODEL = process.env.OPENAI_EMBED_MODEL ?? "openai/text-embedding-3-small";
const CHAT_MODEL = process.env.OPENAI_CHAT_MODEL ?? "anthropic/claude-sonnet-5.5";
// modelo barato e rápido para sugestões curtas (opções do assistente de criação, ligações sugeridas)
export const FAST_MODEL = process.env.OPENAI_FAST_MODEL ?? "anthropic/claude-haiku-5.5";
// modelo usado nas extrações de fidelidade (ingestão de documentos) — mais forte que o padrão
export const EXTRACT_MODEL = process.env.OPENAI_EXTRACT_MODEL ?? "google/gemini-4-hydrogen";
const IMAGE_MODEL = process.env.OPENAI_IMAGE_MODEL ?? "google/gemini-nano-banana-3";
const BASE = process.env.OPENAI_BASE_URL ?? "https://openrouter.ai/api/v1";

const apiKey = () =>
  process.env.OPENROUTER_API_KEY || process.env.OPEN_ROUTER_KEY || process.env.OPENAI_API_KEY || "";

export const aiEnabled = () => !!apiKey();

function key(): string {
  const k = apiKey();
  if (!k) {
    const err = new Error("ai_not_configured") as Error & { statusCode: number };
    err.statusCode = 400;
    throw err;
  }
  return k;
}

// cabeçalhos comuns (X-Title identifica o app no painel do OpenRouter)
const headers = () => ({
  "Content-Type": "application/json",
  Authorization: `Bearer ${key()}`,
  "X-Title": "Loregrid",
});

export async function embed(text: string): Promise<number[]> {
  const res = await fetch(`${BASE}/embeddings`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ model: EMBED_MODEL, input: text.slice(0, 8000) }),
  });
  if (!res.ok) throw new Error(`openai_embed_${res.status}: ${await res.text()}`);
  const json = (await res.json()) as { data: { embedding: number[] }[] };
  return json.data[0].embedding;
}

export type CacheTtl = "5m" | "1h";
/** content é sempre o texto inteiro. Para cache de contexto (modelos Anthropic), marque a mensagem com cache
 *  ou divida-a em parts, cada parte podendo marcar o fim de um trecho que se repete entre chamadas. */
export interface ChatMsg { role: "system" | "user" | "assistant"; content: string; cache?: CacheTtl; parts?: { text: string; cache?: CacheTtl }[]; }

const cacheControl = (ttl: CacheTtl) => (ttl === "1h" ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" });
/** Mensagens no formato do OpenRouter: marcas de cache só para modelos que as usam; os demais recebem texto simples. */
export function wireMessages(messages: ChatMsg[], model: string) {
  const cacheable = model.startsWith("anthropic/");
  return messages.map((m) => {
    if (cacheable && m.parts?.length) return { role: m.role, content: m.parts.map((p) => ({ type: "text", text: p.text, ...(p.cache ? { cache_control: cacheControl(p.cache) } : {}) })) };
    if (cacheable && m.cache) return { role: m.role, content: [{ type: "text", text: m.content, cache_control: cacheControl(m.cache) }] };
    return { role: m.role, content: m.content };
  });
}

/** Para as chamadas antigas (aba Universo): de que projeto é o pedido, para o modo "Claude (chat)". */
export interface ChatMeta { projectId?: string; userId?: string; action?: string }

export async function chat(messages: ChatMsg[], opts: { temperature?: number; json?: boolean; model?: string } = {}, meta?: ChatMeta): Promise<string> {
  if (meta?.projectId && (await providerFor(meta.projectId)) === "claude_chat") {
    const text = await viaChat({ projectId: meta.projectId, userId: meta.userId, agentKey: "", action: meta.action ?? "universo" }, messages, { json: opts.json });
    return opts.json ? jsonOnly(text) : text;
  }
  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      model: opts.model ?? CHAT_MODEL,
      messages,
      temperature: opts.temperature ?? 0.4,
      ...(opts.json ? { response_format: { type: "json_object" } } : {}),
    }),
  });
  if (!res.ok) throw new Error(`openai_chat_${res.status}: ${await res.text()}`);
  const json = (await res.json()) as { choices: { message: { content: string } }[] };
  const text = json.choices[0].message.content ?? "";
  return opts.json ? jsonOnly(text) : text;
}

/** Alguns modelos (Claude, Gemini) põem o JSON dentro de ``` ou com texto em volta: devolve só o objeto. */
export function jsonOnly(raw: string): string {
  let t = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a > 0 || (b >= 0 && b < t.length - 1)) { if (a >= 0 && b > a) t = t.slice(a, b + 1); }
  return t;
}

export interface ChatResult { text: string; model: string; tokensIn: number; tokensOut: number; cost: number | null; cachedTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number; }

// chamada completa para os agentes: modelo escolhido, limite de tempo e uso/custo (US$) informados pelo OpenRouter.
export async function chatCall(
  messages: ChatMsg[],
  opts: { model: string; temperature?: number; maxTokens?: number; timeoutMs?: number },
): Promise<ChatResult> {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: headers(),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 180_000),
    body: JSON.stringify({
      model: opts.model,
      messages: wireMessages(messages, opts.model),
      temperature: opts.temperature ?? 0.7,
      ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
      usage: { include: true },
    }),
  });
  if (!res.ok) throw new Error(`openai_chat_${res.status}: ${(await res.text()).slice(0, 400)}`);
  const json = (await res.json()) as {
    model?: string;
    choices?: { message?: { content?: string | null } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number;
      prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }; completion_tokens_details?: { reasoning_tokens?: number } };
    error?: { message?: string };
  };
  if (json.error) throw new Error(`openai_chat_error: ${json.error.message ?? "erro"}`);
  const text = json.choices?.[0]?.message?.content ?? "";
  if (!text.trim()) throw new Error("openai_chat_empty");
  return {
    text,
    model: json.model ?? opts.model,
    tokensIn: json.usage?.prompt_tokens ?? 0,
    tokensOut: json.usage?.completion_tokens ?? 0,
    cost: typeof json.usage?.cost === "number" ? json.usage.cost : null,
    cachedTokens: json.usage?.prompt_tokens_details?.cached_tokens,
    cacheWriteTokens: json.usage?.prompt_tokens_details?.cache_write_tokens,
    reasoningTokens: json.usage?.completion_tokens_details?.reasoning_tokens,
  };
}

// versão streaming: chama onDelta a cada token e devolve o texto completo ao final.
export async function chatStream(
  messages: ChatMsg[],
  opts: { temperature?: number },
  onDelta: (text: string) => void,
  meta?: ChatMeta,
): Promise<string> {
  if (meta?.projectId && (await providerFor(meta.projectId)) === "claude_chat") {
    const text = await viaChat({ projectId: meta.projectId, userId: meta.userId, agentKey: "", action: meta.action ?? "universo" }, messages);
    onDelta(text);
    return text;
  }
  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ model: CHAT_MODEL, messages, temperature: opts.temperature ?? 0.4, stream: true }),
  });
  if (!res.ok || !res.body) throw new Error(`openai_chat_${res.status}: ${await res.text().catch(() => "")}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? ""; // guarda a linha incompleta
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith("data:")) continue;
      const payload = t.slice(5).trim();
      if (payload === "[DONE]") continue;
      try {
        const delta = (JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] }).choices?.[0]?.delta?.content;
        if (delta) { full += delta; onDelta(delta); }
      } catch { /* ignora keep-alives / fragmentos */ }
    }
  }
  return full;
}

// gera uma imagem (mapa) a partir de um prompt; devolve um data URL (base64) para persistir direto.
// OpenRouter: POST /images devolve data[].b64_json (padrão) ou data[].url (link assinado) → baixamos.
export async function generateImage(prompt: string): Promise<string> {
  const res = await fetch(`${BASE}/images`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ model: IMAGE_MODEL, prompt: prompt.slice(0, 3800), aspect_ratio: "1:1", n: 1 }),
  });
  if (!res.ok) throw new Error(`openai_image_${res.status}: ${await res.text()}`);
  const json = (await res.json()) as { data: { b64_json?: string; url?: string; media_type?: string }[] };
  const item = json.data?.[0];
  if (item?.b64_json) return `data:${item.media_type ?? "image/png"};base64,${item.b64_json}`;
  if (item?.url) {
    const img = await fetch(item.url);
    if (!img.ok) throw new Error(`openai_image_fetch_${img.status}`);
    const buf = Buffer.from(await img.arrayBuffer());
    const ct = img.headers.get("content-type") ?? "image/png";
    return `data:${ct};base64,${buf.toString("base64")}`;
  }
  throw new Error("openai_image_no_data");
}
