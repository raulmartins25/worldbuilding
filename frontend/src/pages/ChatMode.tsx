// Modo "Claude (chat)": o interruptor na página Agentes e o aviso que aparece no mundo enquanto há pedidos esperando o chat.
import { useCallback, useEffect, useState } from "react";
import { IconCloud, IconMessageCircle, IconCopy, IconCheck, IconX, IconLoader2 } from "@tabler/icons-react";
import { api } from "../lib/api";

type Provider = "openrouter" | "claude_chat";
interface Open { id: string; label: string; status: string; createdAt: string; claimedAt: string | null; }

export const CHAT_PROMPT = `Você vai trabalhar como os agentes do meu Loregrid, pelo conector Loregrid.
Sempre que eu disser "continua":
1. chame claude_pegar (se o pedido vier em partes, leia todas);
2. seja exatamente o agente pedido: siga o bloco SISTEMA à risca, no formato pedido, em português do Brasil;
3. entregue com claude_responder (só o que o agente entregaria: o JSON puro ou o texto final);
4. repita até a fila esvaziar.
Não comente entre os passos. No fim, me diga em uma linha o que foi feito.`;

const PROVIDER_EVENT = "lg-ai-provider";
const ago = (d: string) => { const s = Math.max(0, Math.round((Date.now() - Date.parse(d)) / 1000)); return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`; };

function useCopy() {
  const [done, setDone] = useState(false);
  return { done, copy: async (t: string) => { try { await navigator.clipboard.writeText(t); setDone(true); setTimeout(() => setDone(false), 1800); } catch { /* sem permissão */ } } };
}

export function ProviderCard({ projectId }: { projectId: string }) {
  const [p, setP] = useState<Provider | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { done, copy } = useCopy();
  useEffect(() => { api.get<{ provider: Provider }>(`/projects/${projectId}/ai-provider`).then((r) => setP(r.provider)).catch((e) => setErr(String(e?.message ?? e))); }, [projectId]);
  async function choose(v: Provider) {
    if (v === p) return;
    setBusy(true); setErr(null);
    try { const r = await api.put<{ provider: Provider }>(`/projects/${projectId}/ai-provider`, { provider: v }); setP(r.provider); window.dispatchEvent(new CustomEvent(PROVIDER_EVENT, { detail: r.provider })); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  if (!p) return null;
  return (
    <section className="agents-guide cm-card">
      <h3>Quem responde pela IA</h3>
      <div className="cm-opts" role="radiogroup" aria-label="Quem responde pela IA">
        <button role="radio" aria-checked={p === "openrouter"} className={p === "openrouter" ? "on" : ""} disabled={busy} onClick={() => choose("openrouter")}>
          <IconCloud size={18} /><span><b>OpenRouter</b><small>Automático. Cada agente usa o modelo escolhido abaixo e gasta crédito do OpenRouter.</small></span>
        </button>
        <button role="radio" aria-checked={p === "claude_chat"} className={p === "claude_chat" ? "on" : ""} disabled={busy} onClick={() => choose("claude_chat")}>
          <IconMessageCircle size={18} /><span><b>Claude (chat)</b><small>Sem OpenRouter. Cada pedido espera no chat do Claude com o conector do Loregrid; você diz "continua" e ele responde como o agente.</small></span>
        </button>
      </div>
      {p === "claude_chat" && (
        <div className="cm-how">
          <p>Use o app normalmente: conversa com o Condutor, roteiro, "Próximo capítulo", revisões, ações na seleção, comentários. Cada vez que a IA for necessária, aparece um aviso roxo embaixo da tela.
            Então abra um chat do Claude com o conector <b>Loregrid</b> ligado e diga <b>continua</b>. Na primeira vez, cole esta instrução:</p>
          <pre className="cm-prompt">{CHAT_PROMPT}</pre>
          <button onClick={() => void copy(CHAT_PROMPT)}>{done ? <><IconCheck size={14} /> Copiado</> : <><IconCopy size={14} /> Copiar instrução</>}</button>
          <p className="muted cm-small">Os modelos escolhidos abaixo não valem neste modo: quem responde é o modelo escolhido no chat. Busca semântica e geração de imagens de mapa continuam usando o OpenRouter.
            Um pedido sem resposta expira em 60 minutos.</p>
        </div>
      )}
      {err && <div className="agents-err">{err}</div>}
    </section>
  );
}

export function ChatQueueBanner({ projectId }: { projectId: string }) {
  const [p, setP] = useState<Provider>("openrouter");
  const [open, setOpen] = useState<Open[]>([]);
  const [, tick] = useState(0);
  const [hidden, setHidden] = useState(false);
  const { done, copy } = useCopy();
  useEffect(() => {
    const read = () => api.get<{ provider: Provider }>(`/projects/${projectId}/ai-provider`).then((r) => setP(r.provider)).catch(() => undefined);
    void read();
    const on = (e: Event) => setP((e as CustomEvent<Provider>).detail);
    window.addEventListener(PROVIDER_EVENT, on);
    window.addEventListener("focus", read);
    return () => { window.removeEventListener(PROVIDER_EVENT, on); window.removeEventListener("focus", read); };
  }, [projectId]);
  const poll = useCallback(async () => {
    try { const r = await api.get<{ open: Open[] }>(`/projects/${projectId}/handoffs`); setOpen(r.open); if (!r.open.length) setHidden(false); } catch { /* tenta de novo */ }
  }, [projectId]);
  useEffect(() => {
    if (p !== "claude_chat") { setOpen([]); return; }
    void poll();
    const t = setInterval(() => { void poll(); tick((x) => x + 1); }, 3000);
    return () => clearInterval(t);
  }, [p, poll]);
  if (p !== "claude_chat" || !open.length) return null;
  if (hidden) return <button className="cm-pill" onClick={() => setHidden(false)} title="Pedidos esperando o Claude"><IconLoader2 size={14} className="spin" /> {open.length}</button>;
  const first = open[0];
  return (
    <div className="cm-banner" role="status" aria-live="polite">
      <IconLoader2 size={18} className="spin" />
      <div className="cm-banner-txt">
        <b>{first.status === "claimed" ? "O Claude está respondendo" : "Esperando o Claude"}:</b> {first.label} <span className="cm-dim">· há {ago(first.createdAt)}</span>
        {open.length > 1 && <span className="cm-dim"> · mais {open.length - 1} na fila</span>}
        <div className="cm-dim">{first.status === "claimed" ? "Ele já pegou o pedido. Espere a resposta aparecer aqui." : "Abra o chat do Claude com o conector Loregrid e diga \"continua\"."}</div>
      </div>
      <button className="cm-b" onClick={() => void copy("continua")} title="Copia a palavra para colar no chat">{done ? <IconCheck size={14} /> : <IconCopy size={14} />} continua</button>
      <button className="cm-b" title="Cancelar este pedido" onClick={() => { if (window.confirm(`Cancelar o pedido "${first.label}"? Quem pediu no app recebe o aviso e você pode tentar de novo.`)) void api.post(`/handoffs/${first.id}/cancel`, {}).then(poll); }}>Cancelar</button>
      <button className="cm-x" title="Minimizar" onClick={() => setHidden(true)}><IconX size={14} /></button>
    </div>
  );
}
