// Aba "Revisão" do painel lateral: escolher revisores (com custo estimado), acompanhar e tratar os comentários.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  IconCheck, IconX, IconLoader2, IconAlertTriangle, IconPlayerPlay, IconChevronDown, IconChevronRight, IconWand,
  IconRotateClockwise, IconCircleDashed, IconNote, IconSparkles, IconTrash, IconPencil,
} from "@tabler/icons-react";
import { api } from "../../lib/api";
import { fmt } from "../../lib/manuscript";
import { AGENT_META, SEVERITY_LABEL, type ReviewComment } from "../../lib/review";
import type { ReviewState } from "./useReview";
import { NOTE_PREFIX, noteMarks, type MNote, type NotesState } from "./useNotes";

interface Estimate {
  words: number; hasText: boolean; children: number;
  agents: { key: string; name: string; description: string; model: string; modelLabel: string; enabled: boolean; estUsd: number | null }[];
}
export interface EditorApi {
  flush: () => Promise<void>;
  focusComment: (c: ReviewComment) => boolean;
  replaceComment: (c: ReviewComment, text: string) => boolean;
}

const usd = (v: number | null | undefined) => (v == null ? "?" : `US$ ${v < 0.01 && v > 0 ? v.toFixed(3).replace(".", ",") : v.toFixed(2).replace(".", ",")}`);
const PICK_KEY = "loregrid:reviewAgents";

/** Notas do autor para a IA: lista, editar/apagar e o botão "Analisar com IA". */
function NotesBox({ notes, running, activeId, onActivate, editorApi }: {
  notes: NotesState; running: boolean; activeId: string | null; onActivate: (id: string | null) => void;
  editorApi: React.MutableRefObject<EditorApi | null>;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const fresh = notes.notes.filter((n) => n.status === "open");
  const busy = running || notes.analyzing;
  const focus = (n: MNote) => { onActivate(`${NOTE_PREFIX}${n.id}`); editorApi.current?.focusComment(noteMarks([n])[0]); };
  async function analyze(ids?: string[]) { await editorApi.current?.flush(); await notes.analyze(ids); }
  return (
    <div className="nt-box">
      <div className="nt-head">
        <IconNote size={16} /> <b>Notas para a IA</b>
        {notes.notes.length > 0 && <span className="muted">{notes.notes.length}</span>}
      </div>
      {notes.error && <div className="rv-err small"><IconAlertTriangle size={14} /> {notes.error}</div>}
      {notes.notes.length === 0 ? (
        <p className="muted rv-small">Selecione um trecho no texto e escolha <b>Nota para a IA</b>: diga o que incomoda ou o que você quer ali. A IA analisa no contexto do livro e propõe soluções prontas para aplicar.</p>
      ) : (
        <div className="nt-list">
          {notes.notes.map((n) => {
            const active = activeId === `${NOTE_PREFIX}${n.id}`;
            return (
              <div key={n.id} data-cid={`${NOTE_PREFIX}${n.id}`} className={`nt-item${active ? " active" : ""}`} onClick={() => focus(n)}>
                <div className="rv-quote">“{n.quote.length > 160 ? `${n.quote.slice(0, 160)}…` : n.quote}”</div>
                {editing === n.id ? (
                  <div className="nt-edit" onClick={(e) => e.stopPropagation()}>
                    <textarea autoFocus rows={3} value={draft} maxLength={2000} onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { void notes.update(n.id, { note: draft.trim(), status: "open" }); setEditing(null); } }} />
                    <div className="rv-actions">
                      <button className="rv-btn primary" disabled={!draft.trim()} onClick={() => { void notes.update(n.id, { note: draft.trim(), status: "open" }); setEditing(null); }}>Salvar</button>
                      <button className="rv-btn" onClick={() => setEditing(null)}>Cancelar</button>
                    </div>
                  </div>
                ) : (
                  <div className="nt-note">{n.note}</div>
                )}
                <div className="rv-actions" onClick={(e) => e.stopPropagation()}>
                  <span className={`nt-status ${n.status}`}>{n.status === "open" ? "nova" : "analisada · veja as propostas abaixo"}</span>
                  <span className="grow" />
                  <button className="rv-btn" disabled={busy} onClick={() => void analyze([n.id])} title={n.status === "open" ? "Analisar só esta nota" : "Analisar de novo"}><IconSparkles size={13} /></button>
                  <button className="rv-btn" onClick={() => { setEditing(n.id); setDraft(n.note); }} title="Editar a nota"><IconPencil size={13} /></button>
                  <button className="rv-btn" onClick={() => void notes.remove(n.id)} title="Apagar a nota"><IconTrash size={13} /></button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <button className="primary nt-analyze" disabled={!fresh.length || busy} onClick={() => void analyze()}>
        {busy ? <IconLoader2 size={15} className="spin" /> : <IconSparkles size={15} />}
        {busy ? "Analisando…" : fresh.length ? `Analisar com IA (${fresh.length} ${fresh.length === 1 ? "nota" : "notas"})` : "Analisar com IA"}
      </button>
    </div>
  );
}

export function ReviewPanel({
  nodeId, review, notes, activeId, onActivate, editorApi,
}: {
  nodeId: string; review: ReviewState; notes: NotesState; activeId: string | null; onActivate: (id: string | null) => void;
  editorApi: React.MutableRefObject<EditorApi | null>;
}) {
  const { run, comments } = review;
  const [est, setEst] = useState<Estimate | null>(null);
  const [pick, setPick] = useState<Set<string>>(() => {
    try { const s = localStorage.getItem(PICK_KEY); if (s) return new Set(JSON.parse(s) as string[]); } catch { /* sem storage */ }
    return new Set(Object.keys(AGENT_META));
  });
  const [setupOpen, setSetupOpen] = useState(false);
  const [filter, setFilter] = useState<string>("all");
  const [showClosed, setShowClosed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [notFound, setNotFound] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const running = run?.status === "running";

  const loadEst = () => { api.get<Estimate>(`/manuscript/nodes/${nodeId}/review/estimate`).then(setEst).catch(() => setEst(null)); };
  useEffect(() => { setEst(null); setFilter("all"); setNotFound(null); loadEst(); }, [nodeId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (run?.status === "done") loadEst(); }, [run?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // comentário ativo (clicado no texto) → rola até ele
  useEffect(() => {
    if (!activeId) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-cid="${activeId}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeId]);

  const chosen = est?.agents.filter((a) => a.enabled && pick.has(a.key)) ?? [];
  const total = chosen.reduce((s, a) => s + (a.estUsd ?? 0), 0);

  function toggle(k: string) {
    setPick((p) => {
      const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k);
      try { localStorage.setItem(PICK_KEY, JSON.stringify([...n])); } catch { /* sem storage */ }
      return n;
    });
  }
  async function startReview() {
    if (!chosen.length) return;
    setStarting(true);
    try {
      await editorApi.current?.flush(); // revisa o texto como está agora
      if (await review.start(chosen.map((a) => a.key))) { setSetupOpen(false); setFilter("all"); onActivate(null); }
    } finally { setStarting(false); }
  }

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of comments) if (c.status === "open") m.set(c.agent, (m.get(c.agent) ?? 0) + 1);
    return m;
  }, [comments]);
  const openCount = comments.filter((c) => c.status === "open").length;
  const echoCount = comments.filter((c) => c.status === "open" && c.category === "troca espelhada").length;
  const visible = comments
    .filter((c) => (filter === "all" || (filter === "echo" ? c.category === "troca espelhada" : c.agent === filter)) && (showClosed || c.status === "open"))
    .sort((a, b) => a.position - b.position);

  function activate(c: ReviewComment) {
    onActivate(c.id);
    const ok = c.quote ? editorApi.current?.focusComment(c) : false;
    setNotFound(ok ? null : c.id);
  }
  function apply(c: ReviewComment) {
    if (!c.suggestion) return;
    const ok = editorApi.current?.replaceComment(c, c.suggestion);
    if (!ok) { setNotFound(c.id); return; }
    // proposta de uma nota: o servidor resolve a nota e tira as outras propostas dela → recarrega as duas listas
    void review.setStatus(c.id, "applied").then(() => { if (c.noteId) { void review.reload(); void notes.reload(); } });
  }

  const setup = (
    <div className="rv-setup">
      {!est && <div className="muted rv-small">Calculando o custo…</div>}
      {est && !est.hasText && <div className="muted rv-small">{est.children ? "Este capítulo não tem texto próprio: abra cada cena para revisar." : "Escreva um pouco antes de pedir revisão."}</div>}
      {est && est.hasText && (
        <>
          <div className="rv-agents">
            {est.agents.map((a) => {
              const m = AGENT_META[a.key];
              return (
                <label key={a.key} className={`rv-agent${a.enabled ? "" : " off"}`} title={a.description}>
                  <input type="checkbox" disabled={!a.enabled || running} checked={a.enabled && pick.has(a.key)} onChange={() => toggle(a.key)} />
                  <span className="rv-dot" style={{ background: m?.color }} />
                  <span className="grow">{m?.label ?? a.name}<span className="muted rv-model"> · {a.modelLabel}</span></span>
                  <span className="muted rv-cost">{a.enabled ? `~${usd(a.estUsd)}` : "desligado"}</span>
                </label>
              );
            })}
          </div>
          <button className="primary rv-start" disabled={!chosen.length || running || starting} onClick={() => void startReview()}>
            {starting ? <IconLoader2 size={15} className="spin" /> : <IconPlayerPlay size={15} />}
            {run ? "Revisar de novo" : "Revisar este texto"} · ~{usd(total)}
          </button>
          <div className="muted rv-small">{fmt(est.words)} palavras. Cada revisor lê o texto inteiro uma vez; o custo final aparece depois.</div>
        </>
      )}
    </div>
  );

  return (
    <div className="rv-panel" ref={listRef}>
      {review.error && <div className="rv-err"><IconAlertTriangle size={15} /> {review.error}</div>}
      <NotesBox notes={notes} running={running} activeId={activeId} onActivate={onActivate} editorApi={editorApi} />

      {!run && review.loaded && (
        <>
          <p className="muted rv-intro">Especialistas leem este texto e deixam comentários marcados no próprio texto. Cada um olha uma coisa só; escolha quais rodar.</p>
          {setup}
        </>
      )}

      {run && (
        <>
          {(running || run.agents.some((a) => a.status === "failed")) && <div className="rv-run">
            {run.agents.map((a) => {
              const m = AGENT_META[a.key];
              return (
                <span key={a.key} className={`rv-chip st-${a.status}`} title={a.error ?? a.model ?? ""}>
                  {a.status === "running" || a.status === "pending" ? <IconLoader2 size={12} className={a.status === "running" ? "spin" : ""} />
                    : a.status === "failed" ? <IconAlertTriangle size={12} /> : <IconCheck size={12} />}
                  <span className="rv-dot" style={{ background: m?.color }} /> {m?.label ?? a.key}
                  {a.status === "done" && <b>{a.count ?? 0}</b>}
                </span>
              );
            })}
          </div>}
          {running && <p className="muted rv-small">{run.agents.some((a) => a.key === "notes")
            ? "Analisando as suas notas… as propostas aparecem aqui em seguida. Pode continuar escrevendo."
            : "Revisando… os comentários aparecem conforme cada revisor termina. Pode continuar escrevendo em outro capítulo."}</p>}
          {run.agents.some((a) => a.status === "failed") && !running && (
            <div className="rv-err small"><IconAlertTriangle size={14} /> {run.agents.filter((a) => a.status === "failed").map((a) => `${AGENT_META[a.key]?.label ?? a.key}: ${a.error ?? "falhou"}`).join(" · ")}</div>
          )}

          {comments.length > 0 && (
            <div className="rv-filters">
              <button className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>Todos <b>{openCount}</b></button>
              {[...counts.entries()].map(([k, n]) => (
                <button key={k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>
                  <span className="rv-dot" style={{ background: AGENT_META[k]?.color }} /> {AGENT_META[k]?.label ?? k} <b>{n}</b>
                </button>
              ))}
              {echoCount > 0 && (
                <button className={filter === "echo" ? "on" : ""} onClick={() => setFilter("echo")} title="Respostas que só confirmam, repetem ou completam a fala anterior">
                  ↔ Trocas espelhadas <b>{echoCount}</b>
                </button>
              )}
            </div>
          )}
          {!running && comments.length > 0 && openCount === 0 && !showClosed && <p className="muted rv-small">Tudo tratado. 🎉</p>}
          {!running && run.status === "done" && comments.length === 0 && <p className="muted rv-small">{run.agents.some((a) => a.key === "notes") ? "A análise não trouxe propostas." : "Nenhum revisor encontrou problema relevante."}</p>}

          <div className="rv-list">
            {visible.map((c) => {
              const m = AGENT_META[c.agent];
              return (
                <div key={c.id} data-cid={c.id} className={`rv-card sev-${c.severity}${c.id === activeId ? " active" : ""}${c.status !== "open" ? " closed" : ""}`}
                  onClick={() => activate(c)}>
                  <div className="rv-card-head">
                    <span className="rv-badge" style={{ color: m?.color, borderColor: m?.color }}>{m?.label ?? c.agent}</span>
                    <span className={`rv-sev ${c.severity}`}>{SEVERITY_LABEL[c.severity]}</span>
                    {c.category && <span className="muted rv-cat">{c.category}</span>}
                    <span className="grow" />
                    {c.status !== "open" && <span className="muted rv-cat">{c.status === "applied" ? "aplicado" : c.status === "resolved" ? "feito" : "ignorado"}</span>}
                  </div>
                  {c.quote && <div className="rv-quote">“{c.quote}”</div>}
                  {(!c.anchored || notFound === c.id) && c.quote && <div className="muted rv-small">trecho não encontrado no texto {c.anchored ? "(talvez já tenha sido editado)" : ""}</div>}
                  <div className="rv-msg">{c.message}</div>
                  {c.suggestion && <div className="rv-sug"><span className="muted">Sugestão:</span> {c.suggestion}</div>}
                  <div className="rv-actions" onClick={(e) => e.stopPropagation()}>
                    {c.status === "open" ? (
                      <>
                        {c.suggestion && <button className="rv-btn primary" onClick={() => apply(c)} title="Troca o trecho pela sugestão (Ctrl+Z desfaz)"><IconWand size={13} /> Aplicar</button>}
                        <button className="rv-btn" onClick={() => void review.setStatus(c.id, "resolved")} title="Já resolvi do meu jeito"><IconCheck size={13} /> Feito</button>
                        <button className="rv-btn" onClick={() => void review.setStatus(c.id, "dismissed")} title="Não concordo / não é problema"><IconX size={13} /> Ignorar</button>
                      </>
                    ) : (
                      <button className="rv-btn" onClick={() => void review.setStatus(c.id, "open")}><IconRotateClockwise size={13} /> Reabrir</button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {!running && (
            <div className="rv-foot">
              {comments.length > 0 && (
                <label className="rv-small muted"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> mostrar os já tratados</label>
              )}
              <div className="muted rv-small">
                {run.agents.some((a) => a.key === "notes") ? "Análise" : "Revisão"} de {new Date(run.createdAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} · custo {usd(run.costUsd)}
              </div>
              <button className="rv-new" onClick={() => setSetupOpen((v) => !v)}>
                {setupOpen ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />} Nova revisão
              </button>
              {setupOpen && setup}
            </div>
          )}
        </>
      )}
      {!review.loaded && !review.error && <p className="muted rv-small"><IconCircleDashed size={14} className="spin" /> Carregando…</p>}
    </div>
  );
}
