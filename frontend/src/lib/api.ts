const BASE = import.meta.env.VITE_API_URL ?? "/api/v1";

const TOKEN_KEY = "loregrid_token";

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (t: string) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Resposta de erro que não veio da API (ex.: página HTML do proxy): vira uma mensagem legível. */
function friendlyText(status: number, body: string): string {
  const t = body.trim();
  if (!t || t.startsWith("<") || t.length > 300) {
    return status >= 500 || status === 0
      ? `O servidor não respondeu agora (erro ${status}). Espere alguns segundos e tente de novo.`
      : `Não deu certo (erro ${status}). Tente de novo.`;
  }
  return t;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const token = tokenStore.get();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (res.status === 204) return undefined as T;

  const data = res.headers.get("content-type")?.includes("application/json")
    ? await res.json()
    : await res.text();

  if (!res.ok) {
    const message = (data && typeof data === "object" && "error" in data ? data.error : friendlyText(res.status, String(data))) as string;
    if (res.status === 401) tokenStore.clear();
    throw new ApiError(res.status, message || "request_failed");
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body),
  del: <T>(path: string) => request<T>("DELETE", path),
};

export interface StreamEvent { delta?: string; done?: boolean; error?: string; }

// POST que consome uma resposta SSE (data: {...}\n\n), chamando onEvent a cada evento.
export async function streamPost(path: string, body: unknown, onEvent: (e: StreamEvent) => void): Promise<void> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = tokenStore.get();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${BASE}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  if (!res.ok || !res.body) {
    if (res.status === 401) tokenStore.clear();
    const raw = await res.text().catch(() => "");
    let msg = "";
    try { msg = (JSON.parse(raw) as { error?: string }).error ?? ""; } catch { msg = friendlyText(res.status, raw); }
    throw new ApiError(res.status, msg || "stream_failed");
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith("data:")) continue;
      try { onEvent(JSON.parse(t.slice(5).trim()) as StreamEvent); } catch { /* keep-alive/fragmento */ }
    }
  }
}
