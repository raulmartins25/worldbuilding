// Comentários na margem do texto, no estilo Google Docs: um cartão por trecho, alinhado à altura dele, com a conversa
// autor ↔ IA, as propostas (Aplicar) e ✓ para resolver. Em tela estreita só o comentário ativo aparece, flutuando
// abaixo do trecho; no celular ele abre como uma folha na parte de baixo da tela.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { IconCheck, IconSparkles, IconTrash, IconLoader2, IconSend, IconX, IconWand, IconAlertTriangle } from "@tabler/icons-react";
import { findQuote, indexDoc } from "../../lib/review";
import { awaitingAi, type MNote, type NotesState } from "./useNotes";

const ago = (iso: string) => {
  const d = (Date.now() - Date.parse(iso)) / 60000;
  if (d < 1) return "agora";
  if (d < 60) return `há ${Math.round(d)} min`;
  if (d < 1440) return `há ${Math.round(d / 60)} h`;
  return new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
};

export function CommentCard({ note, notes, active, onActivate, onApply, onClose }: {
  note: MNote; notes: NotesState; active: boolean;
  onActivate: () => void; onApply: (messageId: string, index: number, texto: string) => void; onClose?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const busy = notes.busy.has(note.id);
  const waiting = awaitingAi(note);
  const first = note.messages[0];
  const rest = note.messages.slice(1);

  async function send() {
    const t = draft.trim();
    if (!t || sending) return;
    setSending(true);
    try { if (await notes.reply(note.id, t)) setDraft(""); } finally { setSending(false); }
  }

  return (
    <div className={`cm-card${active ? " active" : ""}`} onClick={() => { if (!active) onActivate(); }} data-note={note.id}>
      <div className="cm-head">
        <span className="cm-av">V</span>
        <span className="cm-who">Você<small>{ago(note.createdAt)}</small></span>
        <span className="grow" />
        <button className="cm-ico" title="Resolver (some da margem)" onClick={(e) => { e.stopPropagation(); void notes.resolve(note.id); }}><IconCheck size={16} /></button>
        {active && <button className="cm-ico" title="Apagar comentário" onClick={(e) => { e.stopPropagation(); void notes.remove(note.id); }}><IconTrash size={15} /></button>}
        {onClose && <button className="cm-ico" title="Fechar" onClick={(e) => { e.stopPropagation(); onClose(); }}><IconX size={16} /></button>}
      </div>
      {active && <div className="cm-quote">“{note.quote.length > 140 ? `${note.quote.slice(0, 140)}…` : note.quote}”</div>}
      <div className={`cm-text${active ? "" : " clamp"}`}>{first?.text ?? note.note}</div>
      {!active && rest.length > 0 && <div className="cm-more">{rest.length} {rest.length === 1 ? "resposta" : "respostas"}{rest.some((m) => m.role === "ai") ? " · IA respondeu" : ""}</div>}

      {active && rest.map((m) => (
        <div key={m.id} className={`cm-msg ${m.role}`}>
          <div className="cm-head">
            <span className={`cm-av ${m.role}`}>{m.role === "ai" ? <IconSparkles size={13} /> : "V"}</span>
            <span className="cm-who">{m.role === "ai" ? "IA" : "Você"}<small>{ago(m.createdAt)}</small></span>
          </div>
          {m.text && <div className="cm-text">{m.text}</div>}
          {m.proposals.map((p, i) => (
            <div key={i} className={`cm-prop${p.applied ? " applied" : ""}`}>
              <div className="cm-prop-t"><b>{m.proposals.length > 1 ? `${i + 1}. ` : ""}{p.titulo}</b>{p.explicacao && <span> — {p.explicacao}</span>}</div>
              {p.texto && <div className="cm-prop-x">{p.texto}</div>}
              {p.texto && (p.applied
                ? <span className="cm-applied"><IconCheck size={13} /> aplicada no texto</span>
                : <button className="cm-btn primary" onClick={(e) => { e.stopPropagation(); onApply(m.id, i, p.texto); }} title="Troca o trecho por este texto (Ctrl+Z desfaz)"><IconWand size={13} /> Aplicar</button>)}
            </div>
          ))}
        </div>
      ))}

      {active && busy && <div className="cm-thinking"><IconLoader2 size={14} className="spin" /> A IA está lendo o capítulo…</div>}
      {active && (
        <div className="cm-foot" onClick={(e) => e.stopPropagation()}>
          <button className={`cm-btn${waiting ? " primary" : ""} cm-ai`} disabled={busy} onClick={() => void notes.askAi(note.id)}>
            {busy ? <IconLoader2 size={14} className="spin" /> : <IconSparkles size={14} />} {rest.some((m) => m.role === "ai") && !waiting ? "Pedir outra análise" : "Analisar com IA"}
          </button>
          <div className="cm-reply">
            <textarea rows={1} value={draft} placeholder="Responder…" maxLength={2000} disabled={sending}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} />
            <button className="cm-ico" disabled={!draft.trim() || sending} onClick={() => void send()} title="Enviar (Enter)"><IconSend size={15} /></button>
          </div>
          {waiting && rest.length > 0 && !busy && <div className="cm-hint">Responda e clique em <b>Analisar com IA</b> para a IA continuar a conversa.</div>}
        </div>
      )}
    </div>
  );
}

/** Margem de comentários (tela larga), comentário flutuante (tela estreita) ou folha embaixo (celular). */
export function CommentsLayer({ editor, sheetRef, notes, activeId, onActivate, mode }: {
  editor: Editor | null; sheetRef: React.RefObject<HTMLDivElement>; notes: NotesState;
  activeId: string | null; onActivate: (id: string | null) => void; mode: "margin" | "float" | "sheet";
}) {
  const [tops, setTops] = useState<Record<string, number>>({});
  const [anchors, setAnchors] = useState<Record<string, { top: number; bottom: number }>>({});
  const cards = useRef(new Map<string, HTMLDivElement>());
  const [tick, setTick] = useState(0);

  // onde cada trecho comentado está na folha
  const measureAnchors = useCallback(() => {
    if (!editor || editor.isDestroyed || !sheetRef.current) return;
    const base = sheetRef.current.getBoundingClientRect().top;
    const idx = indexDoc(editor.state.doc);
    const out: Record<string, { top: number; bottom: number }> = {};
    for (const n of notes.notes) {
      const r = findQuote(idx, n.quote, n.position);
      if (!r) continue;
      try {
        const a = editor.view.coordsAtPos(r.from), b = editor.view.coordsAtPos(r.to);
        out[n.id] = { top: a.top - base, bottom: b.bottom - base };
      } catch { /* posição fora do documento */ }
    }
    setAnchors(out);
  }, [editor, notes.notes, sheetRef]);

  useEffect(() => {
    measureAnchors();
    if (!editor) return;
    let t: number | undefined;
    const later = () => { window.clearTimeout(t); t = window.setTimeout(measureAnchors, 120); };
    editor.on("update", later);
    window.addEventListener("resize", later);
    const ro = sheetRef.current ? new ResizeObserver(later) : null;
    if (ro && sheetRef.current) ro.observe(sheetRef.current);
    return () => { editor.off("update", later); window.removeEventListener("resize", later); ro?.disconnect(); window.clearTimeout(t); };
  }, [editor, measureAnchors, sheetRef]);

  // margem: empilha os cartões sem sobrepor; o ativo fica alinhado ao trecho e empurra os outros
  useLayoutEffect(() => {
    if (mode !== "margin") return;
    const list = notes.notes.filter((n) => anchors[n.id]).sort((a, b) => anchors[a.id].top - anchors[b.id].top);
    const h = (id: string) => cards.current.get(id)?.offsetHeight ?? 80;
    const out: Record<string, number> = {};
    const gap = 10;
    const ai = activeId ? list.findIndex((n) => n.id === activeId) : -1;
    if (ai < 0) {
      let bottom = -Infinity;
      for (const n of list) { const t = Math.max(anchors[n.id].top, bottom + gap); out[n.id] = t; bottom = t + h(n.id); }
    } else {
      out[list[ai].id] = anchors[list[ai].id].top;
      let bottom = out[list[ai].id] + h(list[ai].id);
      for (let i = ai + 1; i < list.length; i++) { const t = Math.max(anchors[list[i].id].top, bottom + gap); out[list[i].id] = t; bottom = t + h(list[i].id); }
      let top = out[list[ai].id];
      for (let i = ai - 1; i >= 0; i--) { const t = Math.min(anchors[list[i].id].top, top - gap - h(list[i].id)); out[list[i].id] = t; top = t; }
    }
    // nada acima do topo da folha: se o primeiro passou, desce todos
    const minTop = Math.min(0, ...Object.values(out));
    if (minTop < 0) for (const k of Object.keys(out)) out[k] -= minTop;
    setTops(out);
  }, [anchors, notes.notes, activeId, mode, tick]);

  // altura dos cartões mudou (abriu a conversa, chegou resposta) → reempilha
  useEffect(() => {
    if (mode !== "margin") return;
    const ro = new ResizeObserver(() => setTick((x) => x + 1));
    cards.current.forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [mode, notes.notes, activeId]);

  // aplicar uma proposta: troca o trecho no texto e avisa o servidor do trecho novo
  const apply = (n: MNote) => (messageId: string, index: number, texto: string) => {
    if (!editor) return;
    const r = findQuote(indexDoc(editor.state.doc), n.quote, n.position);
    if (!r) { alertMissing(); return; }
    editor.view.dispatch(editor.state.tr.insertText(texto, r.from, r.to).scrollIntoView());
    void notes.apply(n.id, messageId, index, texto);
  };
  const alertMissing = () => notes.fail("Não achei o trecho no texto (talvez tenha sido editado). Selecione o trecho de novo e comente.");
  const activate = (id: string) => onActivate(id);

  if (mode === "margin") {
    return (
      <div className="ms-margin" onClick={(e) => { if (e.target === e.currentTarget) onActivate(null); }}>
        {notes.error && <div className="cm-err" style={{ top: 0 }}><IconAlertTriangle size={14} /> {notes.error} <button className="cm-ico" onClick={notes.clearError}><IconX size={13} /></button></div>}
        {notes.notes.filter((n) => anchors[n.id]).map((n) => (
          <div key={n.id} className="cm-slot" style={{ top: tops[n.id] ?? anchors[n.id].top }} ref={(el) => { if (el) cards.current.set(n.id, el); else cards.current.delete(n.id); }}>
            <CommentCard note={n} notes={notes} active={activeId === n.id} onActivate={() => activate(n.id)} onApply={apply(n)} />
          </div>
        ))}
      </div>
    );
  }

  const n = activeId ? notes.notes.find((x) => x.id === activeId) : undefined;
  if (!n) return null;
  if (mode === "sheet") {
    return (
      <div className="cm-sheet-back" onClick={() => onActivate(null)}>
        <div className="cm-sheet" onClick={(e) => e.stopPropagation()}>
          {notes.error && <div className="cm-err static"><IconAlertTriangle size={14} /> {notes.error}</div>}
          <CommentCard note={n} notes={notes} active onActivate={() => {}} onApply={apply(n)} onClose={() => onActivate(null)} />
        </div>
      </div>
    );
  }
  const a = anchors[n.id];
  if (!a) return null;
  return (
    <div className="cm-float" style={{ top: a.bottom + 8 }}>
      {notes.error && <div className="cm-err static"><IconAlertTriangle size={14} /> {notes.error}</div>}
      <CommentCard note={n} notes={notes} active onActivate={() => {}} onApply={apply(n)} onClose={() => onActivate(null)} />
    </div>
  );
}
