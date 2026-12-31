// Criação com o Condutor: o chat (uma pergunta por vez, com opções, recomendação, "decide você" e "deixa em aberto"),
// a barra de fases e o painel da bíblia que cresce ao lado.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { IconSend, IconMicrophone, IconPlayerStop, IconLoader2, IconAlertTriangle, IconRefresh, IconCheck, IconBook2, IconLayoutList, IconChevronDown } from "@tabler/icons-react";
import { api, ApiError } from "../../lib/api";
import { useDictation } from "../../lib/dictation";
import { useIsMobile } from "../../lib/useIsMobile";
import { BiblePanel } from "./BiblePanel";
import { ConflictCard, ImpactCard, NamesCard, PhaseCard, QuestionCard, RecordChips, Rich, SamplesCard, TaskCard } from "./StudioCards";
import type { Item, LogRow, Msg, Overview, SendKind } from "./types";
import "./studio.css";

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error)?.message ?? String(e));

export function StudioView({ projectId }: { projectId: string }) {
  const base = `/projects/${projectId}/studio`;
  const [ov, setOv] = useState<Overview | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [log, setLog] = useState<LogRow[]>([]);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [kickFailed, setKickFailed] = useState(false);
  const [waitNote, setWaitNote] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [viaVoice, setViaVoice] = useState(false);
  const [mobileTab, setMobileTab] = useState<"chat" | "biblia">("chat");
  const narrow = useIsMobile(900);
  const [phasesOpen, setPhasesOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const loadOv = useCallback(async () => { try { setOv(await api.get<Overview>(base)); } catch (e) { setErr(errMsg(e)); } }, [base]);
  const loadMsgs = useCallback(async () => { try { setMsgs((await api.get<{ messages: Msg[] }>(`${base}/messages`)).messages); } catch (e) { setErr(errMsg(e)); } }, [base]);
  const loadBible = useCallback(async () => { try { const r = await api.get<{ items: Item[]; log: LogRow[] }>(`${base}/bible`); setItems(r.items); setLog(r.log); } catch { /* painel tenta de novo depois */ } }, [base]);
  const refresh = useCallback(() => Promise.all([loadOv(), loadMsgs(), loadBible()]), [loadOv, loadMsgs, loadBible]);
  useEffect(() => { void refresh(); }, [refresh]);

  // fichas sendo geradas pelo Guardião: acompanha
  const generating = !!ov?.phases.some((p) => p.materialize?.status === "running");
  useEffect(() => {
    if (!generating) return;
    const t = window.setInterval(() => void loadOv(), 3000);
    return () => window.clearInterval(t);
  }, [generating, loadOv]);

  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" }); }, [msgs.length, sending]);

  const dict = useDictation((t) => { setDraft((d) => (d ? `${d.replace(/\s+$/, "")} ${t}` : t)); setViaVoice(true); });

  async function send(text: string, kind: SendKind = "text", attach?: string) {
    const t = text.trim();
    if (!t || sending) return;
    if (dict.listening) dict.stop();
    setErr(null); setSending(true);
    const temp: Msg = { id: `tmp-${Date.now()}`, role: "user", content: t, card: null, meta: { display: t, kind }, created_at: new Date().toISOString() };
    setMsgs((m) => [...m, temp]);
    setDraft(""); setViaVoice(false);
    try {
      const r = await api.post<{ user: Msg | null; assistant: Msg }>(`${base}/turn`, { text: t, kind, attach });
      setMsgs((m) => [...m.filter((x) => x.id !== temp.id), ...(r.user ? [r.user] : []), r.assistant]);
      void loadBible(); void loadOv();
    } catch (e) {
      setErr(errMsg(e));
      await loadMsgs(); // a mensagem do autor fica salva; "Tentar de novo" pede só a resposta
    } finally { setSending(false); }
  }

  async function turnOnly(kickoff: boolean) {
    setErr(null); setKickFailed(false); setSending(true);
    try {
      const r = await api.post<{ assistant: Msg }>(`${base}/turn`, kickoff ? { kickoff: true } : {});
      setMsgs((m) => [...m, r.assistant]);
      void loadBible(); void loadOv();
    } catch (e) { setErr(errMsg(e)); if (kickoff) setKickFailed(true); } finally { setSending(false); }
  }

  // espera o Guardião terminar as fichas antes de abrir a fase seguinte: duas respostas de IA ao mesmo tempo
  // reservam crédito em dobro no OpenRouter e a segunda pode ser recusada
  async function waitGuardian() {
    setWaitNote("O Guardião está gerando as fichas. A próxima fase abre assim que ele terminar…");
    setSending(true);
    try {
      for (let i = 0; i < 60; i++) {
        const o = await api.get<Overview>(base);
        setOv(o);
        if (!o.phases.some((p) => p.materialize?.status === "running")) return;
        await new Promise((r) => setTimeout(r, 3000));
      }
    } catch { /* abre a fase mesmo assim */ } finally { setWaitNote(null); setSending(false); }
  }

  async function act(id: string, action: string, body?: string) {
    try { await api.post(`${base}/items/${id}`, { action, body }); await Promise.all([loadBible(), loadOv()]); } catch (e) { setErr(errMsg(e)); }
  }

  async function resolveConflict(messageId: string, key: string, choice: "manter" | "trocar") {
    try { await api.post(`${base}/conflict`, { messageId, key, choice }); await refresh(); } catch (e) { setErr(errMsg(e)); }
  }

  async function approvePhase(phase: string, messageId: string) {
    try {
      const r = await api.post<{ all: boolean }>(`${base}/phase/approve`, { phase, messageId });
      await refresh();
      if (!r.all) { await waitGuardian(); await turnOnly(true); }
    } catch (e) { setErr(errMsg(e)); }
  }

  async function goPhase(key: string) {
    if (!ov?.studio || key === ov.studio.phase || sending) return;
    const title = ov.phases.find((p) => p.key === key)?.title;
    if (!window.confirm(`Ir para a fase "${title}"? O que já foi decidido continua valendo.`)) return;
    try { await api.put(`${base}/phase`, { phase: key }); await refresh(); await turnOnly(true); } catch (e) { setErr(errMsg(e)); }
  }

  async function setMode(mode: "entrevista" | "proposta") {
    try { await api.put(`${base}/mode`, { mode }); await loadOv(); } catch (e) { setErr(errMsg(e)); }
  }

  const focusInput = () => { setMobileTab("chat"); window.setTimeout(() => inputRef.current?.focus(), 30); };

  // a última resposta do Condutor é a única interativa
  const lastAssistant = useMemo(() => { for (let i = msgs.length - 1; i >= 0; i--) { if (msgs[i].role === "user") return null; if (msgs[i].role === "assistant") return msgs[i].id; } return null; }, [msgs]);
  const needsReply = msgs.length > 0 && msgs[msgs.length - 1].role === "user" && !sending;
  const phaseTitle = (k: string) => ov?.phases.find((p) => p.key === k)?.title ?? k;

  if (err && !ov) return <div className="st-page"><div className="nc-err"><IconAlertTriangle size={16} /> {err}</div></div>;
  if (!ov) return <div className="st-page"><p className="muted"><IconLoader2 size={16} className="spin" /> Carregando a conversa…</p></div>;
  if (!ov.studio) return <div className="st-page"><p className="muted">Este mundo não foi criado pelo Condutor. A criação em conversa começa em "Seus mundos" → "Criar do zero com IA".</p></div>;
  const allDone = ov.studio.phasesDone.length === ov.phases.length;

  return (
    <div className={`st-layout m-${mobileTab}`}>
      <header className="st-bar">
        {narrow ? (() => {
          const ci = Math.max(0, ov.phases.findIndex((p) => p.current));
          const cur = ov.phases[ci];
          const pct = cur?.progress.total ? Math.round((cur.progress.covered.length / cur.progress.total) * 100) : 0;
          return (
            <div className="st-phase-pick">
              <button className="st-phase-cur" onClick={() => setPhasesOpen((v) => !v)} aria-expanded={phasesOpen}>
                <span className="st-phase-n">{ci + 1}</span>
                <span className="st-phase-cur-t"><small>Fase {ci + 1} de {ov.phases.length}</small>{cur?.title}</span>
                <span className="st-phase-bar"><span style={{ width: `${pct}%` }} /></span>
                {ov.phases.some((p) => p.materialize?.status === "running") && <IconLoader2 size={13} className="spin" />}
                <IconChevronDown size={16} />
              </button>
              {phasesOpen && (
                <div className="st-phase-list" onClick={() => setPhasesOpen(false)}>
                  {ov.phases.map((p, i) => (
                    <button key={p.key} className={`st-phase${p.current ? " on" : ""}${p.done ? " done" : ""}`} onClick={() => void goPhase(p.key)}>
                      <span className="st-phase-n">{p.done ? <IconCheck size={12} /> : i + 1}</span>
                      <span className="grow">{p.title}<small className="muted"> · {p.done ? "aprovada" : p.current ? "agora" : `${p.progress.covered.length}/${p.progress.total}`}</small></span>
                      {p.materialize?.stale && <span className="st-dot" title="Fichas desatualizadas" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })() : <div className="st-phases">
          {ov.phases.map((p, i) => {
            const pct = p.progress.total ? Math.round((p.progress.covered.length / p.progress.total) * 100) : 0;
            return (
              <button key={p.key} className={`st-phase${p.current ? " on" : ""}${p.done ? " done" : ""}`} onClick={() => void goPhase(p.key)} title={p.goal}>
                <span className="st-phase-n">{p.done ? <IconCheck size={12} /> : i + 1}</span>
                <span className="st-phase-t">{p.title}</span>
                <span className="st-phase-bar"><span style={{ width: `${p.done ? 100 : pct}%` }} /></span>
                {p.materialize?.status === "running" && <IconLoader2 size={12} className="spin" />}
                {p.materialize?.stale && <span className="st-dot" title="Fichas desatualizadas" />}
              </button>
            );
          })}
        </div>}
        <Link className="st-roteiro-link" to={`/worlds/${projectId}/criacao/roteiro`} title="Arco, capítulos, roteiro das cenas, continuidade, segredos e elenco sugerido"><IconLayoutList size={15} /> Roteiro</Link>
        <div className="st-mode" role="group" aria-label="modo">
          <button className={ov.studio.mode === "entrevista" ? "on" : ""} onClick={() => void setMode("entrevista")} title="O Condutor pergunta e você decide">Entrevista</button>
          <button className={ov.studio.mode === "proposta" ? "on" : ""} onClick={() => void setMode("proposta")} title="O Condutor já traz propostas prontas para você ajustar">Proposta pronta</button>
        </div>
        <div className="st-mobile-tabs">
          <button className={mobileTab === "chat" ? "on" : ""} onClick={() => setMobileTab("chat")}>Conversa</button>
          <button className={mobileTab === "biblia" ? "on" : ""} onClick={() => setMobileTab("biblia")}>Bíblia ({ov.counts.decidido ?? 0}{ov.counts.proposta ? ` +${ov.counts.proposta}` : ""})</button>
        </div>
      </header>

      <MaterializeLine ov={ov} onlyAttention={narrow} onRun={async (k) => { try { await api.post(`${base}/phase/${k}/materialize`, {}); await loadOv(); } catch (e) { setErr(errMsg(e)); } }} />

      <section className="st-chat">
        <div className="st-msgs" ref={listRef}>
          {msgs.map((m) => {
            if (m.role === "note") return (
              <div key={m.id} className="st-note-wrap">
                <div className="st-note">{m.content}</div>
                {m.card?.impacto && <ImpactCard id={m.card.impacto} projectId={projectId} />}
              </div>
            );
            if (m.role === "user") return <div key={m.id} className="st-msg user"><div className="st-bubble">{m.meta?.display ?? m.content}</div></div>;
            const c = m.card ?? {};
            const active = m.id === lastAssistant && !sending;
            return (
              <div key={m.id} className="st-msg bot">
                <div className="st-avatar">C</div>
                <div className="st-bot">
                  {m.content && <Rich text={m.content} />}
                  {c.registros && <RecordChips recs={c.registros} onAct={(id, a) => void act(id, a)} />}
                  {c.conflitos?.map((x) => <ConflictCard key={x.key} c={x} onResolve={(ch) => void resolveConflict(m.id, x.key, ch)} />)}
                  {c.amostras && <SamplesCard samples={c.amostras} kind={c.amostrasTipo} active={active} onSend={send} />}
                  {c.tarefa && <TaskCard t={c.tarefa} projectId={projectId} />}
                  {c.impactos?.map((iid) => <ImpactCard key={iid} id={iid} projectId={projectId} />)}
                  {c.nomes && <NamesCard names={c.nomes} kind={c.nomesTipo} active={active} onSend={send} />}
                  {c.pergunta && <QuestionCard q={c.pergunta} active={active} onSend={send} onOther={focusInput} />}
                  {c.fase?.concluida && <PhaseCard f={c.fase} title={phaseTitle(c.fase.fase)} active={active || !c.fase.aprovada} onApprove={() => void approvePhase(c.fase!.fase, m.id)} onAdjust={focusInput} />}
                </div>
              </div>
            );
          })}
          {sending && <div className="st-msg bot"><div className="st-avatar">C</div><div className="st-typing"><span /><span /><span /> <em>O Condutor está pensando…</em></div></div>}
          {allDone && (
            <div className="st-done">
              <IconCheck size={18} /> Todas as fases de criação estão aprovadas. Agora é escrever: abra o Roteiro e use "Escrever este capítulo" em cada capítulo roteirizado.
              <Link to={`/worlds/${projectId}/criacao/roteiro?aba=capitulos`} className="nc-btn-link"><IconBook2 size={14} /> Abrir o Roteiro</Link>
            </div>
          )}
        </div>
        {waitNote && <div className="st-wait">{waitNote}</div>}
        {err && (
          <div className="st-err"><IconAlertTriangle size={14} /> {err}
            {(needsReply || kickFailed) && <button onClick={() => void turnOnly(kickFailed && !needsReply)}><IconRefresh size={13} /> Tentar de novo</button>}
          </div>
        )}
        <div className="st-composer">
          <textarea ref={inputRef} rows={2} value={draft} placeholder={dict.listening ? "Ouvindo… fale à vontade" : "Escreva sua resposta, uma ideia ou uma correção…"}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(draft, viaVoice ? "dictation" : "text"); } }} />
          {dict.interim && <div className="st-interim">{dict.interim}</div>}
          <div className="st-composer-acts">
            {dict.supported && (
              <button className={`st-mic${dict.listening ? " on" : ""}`} onClick={() => (dict.listening ? dict.stop() : dict.start())} title={dict.listening ? "Parar o ditado" : "Falar em vez de escrever"}>
                {dict.listening ? <IconPlayerStop size={17} /> : <IconMicrophone size={17} />}
              </button>
            )}
            <span className="muted st-small grow">{dict.error ?? "Enter envia · Shift+Enter quebra linha"}</span>
            <button className="primary" disabled={!draft.trim() || sending} onClick={() => void send(draft, viaVoice ? "dictation" : "text")}><IconSend size={15} /> Enviar</button>
          </div>
        </div>
      </section>

      <BiblePanel items={items} log={log} sections={ov.sections} onAct={act} onAsk={(t) => { setMobileTab("chat"); void send(t); }} />
    </div>
  );
}

function MaterializeLine({ ov, onRun, onlyAttention }: { ov: Overview; onRun: (phase: string) => void; onlyAttention?: boolean }) {
  // no celular a faixa só aparece quando algo pede atenção (gerando, falhou ou desatualizado)
  const done = ov.phases.filter((p) => (p.done || p.materialize) && (!onlyAttention || p.materialize?.status === "running" || p.materialize?.status === "failed" || p.materialize?.stale || (p.done && !p.materialize)));
  if (!done.length) return null;
  return (
    <div className="st-mat">
      <span className="muted">Fichas no Universo:</span>
      {done.map((p) => {
        const m = p.materialize;
        return (
          <span key={p.key} className={`st-mat-i ${m?.status ?? "none"}${m?.stale ? " stale" : ""}`}>
            {p.title}:{" "}
            {m?.status === "running" ? <><IconLoader2 size={11} className="spin" /> gerando</>
              : m?.status === "failed" ? <>falhou <button onClick={() => onRun(p.key)}>tentar de novo</button></>
              : m?.status === "done" ? <>{m.fichas ?? 0} fichas{m.guide ? " + guia" : ""}{m.stale && <> · desatualizadas <button onClick={() => onRun(p.key)}>atualizar</button></>}</>
              : <button onClick={() => onRun(p.key)}>gerar</button>}
          </span>
        );
      })}
    </div>
  );
}
