// Editor de um capítulo/cena: texto rico, salvamento automático e nomes ligados às fichas.
import { useCallback, useEffect, useRef, useState, type MouseEvent as RMouseEvent } from "react";
import { useEditor, EditorContent, BubbleMenu, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Highlight from "@tiptap/extension-highlight";
import Placeholder from "@tiptap/extension-placeholder";
import Typography from "@tiptap/extension-typography";
import {
  IconBold, IconItalic, IconUnderline, IconStrikethrough, IconH2, IconH3, IconQuote, IconList,
  IconListNumbers, IconSeparator, IconHighlight, IconArrowBackUp, IconArrowForwardUp, IconMaximize,
  IconMinimize, IconCloudCheck, IconCloudUpload, IconAlertTriangle, IconExternalLink, IconSparkles, IconMessagePlus,
} from "@tabler/icons-react";
import { api } from "../../lib/api";
import { EntityLinks, citedEntities, entityLinksKey, type Matcher, type NameEntry } from "../../lib/entityLinks";
import { KIND_LABEL, STATUS_META, countWords, fmt, type MNode, type MNodeFull, type MStatus } from "../../lib/manuscript";
import { typeMeta, STATUS_LABEL } from "../../lib/entryTypes";
import { EntryIcon } from "../../lib/EntryIcon";
import { TYPE_TEMPLATES } from "../../lib/templates";
import type { EntryType } from "../../lib/types";
import { AiTarget, AiActions, AiPanel, useSelectionAI } from "./SelectionAI";
import { ReviewMarks, reviewKey, indexDoc, findQuote, posToOffset, type ReviewComment } from "../../lib/review";
import type { EditorApi } from "./ReviewPanel";
import { CommentsLayer } from "./Comments";
import { BannedMarks, bannedKey, findBanned, type BannedRule } from "../../lib/banned";
import { NOTE_PREFIX, type NotesState } from "./useNotes";
import { useIsMobile } from "../../lib/useIsMobile";
import { TextSelection } from "@tiptap/pm/state";

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";
const AUTOSAVE_MS = 1200;

function Tool({ on, active, title, children, disabled }: { on: () => void; active?: boolean; title: string; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button type="button" title={title} aria-label={title} disabled={disabled} className={`ms-tool${active ? " on" : ""}`}
      onMouseDown={(e) => { e.preventDefault(); on(); }}>{children}</button>
  );
}

function Toolbar({ editor, extra }: { editor: Editor; extra?: React.ReactNode }) {
  const c = () => editor.chain().focus();
  return (
    <div className="ms-toolbar">
      <Tool title="Negrito (Ctrl+B)" active={editor.isActive("bold")} on={() => c().toggleBold().run()}><IconBold size={16} /></Tool>
      <Tool title="Itálico (Ctrl+I)" active={editor.isActive("italic")} on={() => c().toggleItalic().run()}><IconItalic size={16} /></Tool>
      <Tool title="Sublinhado (Ctrl+U)" active={editor.isActive("underline")} on={() => c().toggleUnderline().run()}><IconUnderline size={16} /></Tool>
      <Tool title="Riscado" active={editor.isActive("strike")} on={() => c().toggleStrike().run()}><IconStrikethrough size={16} /></Tool>
      <Tool title="Marca-texto" active={editor.isActive("highlight")} on={() => c().toggleHighlight().run()}><IconHighlight size={16} /></Tool>
      <span className="ms-tool-sep" />
      <Tool title="Título" active={editor.isActive("heading", { level: 2 })} on={() => c().toggleHeading({ level: 2 }).run()}><IconH2 size={16} /></Tool>
      <Tool title="Subtítulo" active={editor.isActive("heading", { level: 3 })} on={() => c().toggleHeading({ level: 3 }).run()}><IconH3 size={16} /></Tool>
      <Tool title="Citação / epígrafe" active={editor.isActive("blockquote")} on={() => c().toggleBlockquote().run()}><IconQuote size={16} /></Tool>
      <Tool title="Lista" active={editor.isActive("bulletList")} on={() => c().toggleBulletList().run()}><IconList size={16} /></Tool>
      <Tool title="Lista numerada" active={editor.isActive("orderedList")} on={() => c().toggleOrderedList().run()}><IconListNumbers size={16} /></Tool>
      <Tool title="Quebra de cena (* * *)" on={() => c().setHorizontalRule().run()}><IconSeparator size={16} /></Tool>
      <span className="ms-tool-sep" />
      <Tool title="Desfazer (Ctrl+Z)" disabled={!editor.can().undo()} on={() => c().undo().run()}><IconArrowBackUp size={16} /></Tool>
      <Tool title="Refazer (Ctrl+Shift+Z)" disabled={!editor.can().redo()} on={() => c().redo().run()}><IconArrowForwardUp size={16} /></Tool>
      {extra}
    </div>
  );
}

// mini-ficha que aparece sobre um nome reconhecido
function EntityCard({ e, x, y, onOpen, onEnter, onLeave }: { e: NameEntry; x: number; y: number; onOpen: () => void; onEnter: () => void; onLeave: () => void }) {
  const m = typeMeta(e.type);
  const fields = (TYPE_TEMPLATES[e.type as EntryType] ?? [])
    .map((f) => ({ label: f.label, v: e.metadata?.[f.key] }))
    .filter((f) => f.v != null && String(f.v).trim())
    .slice(0, 3);
  const left = Math.max(8, Math.min(x, window.innerWidth - 316));
  const top = Math.min(y, window.innerHeight - 220);
  return (
    <div className="entity-card" style={{ left, top, borderTopColor: m.color }} onMouseEnter={onEnter} onMouseLeave={onLeave}>
      <div className="entity-card-head">
        <span className="entity-card-avatar" style={{ background: m.tint, borderColor: m.color }}><EntryIcon type={e.type} size={16} color={m.color} /></span>
        <div style={{ minWidth: 0 }}>
          <div className="entity-card-title">{e.title}</div>
          <div className="entity-card-type" style={{ color: m.ink }}>{m.label}{e.status && e.status !== "draft" ? ` · ${STATUS_LABEL[e.status] ?? e.status}` : ""}</div>
        </div>
      </div>
      {e.aliases?.length > 0 && <div className="entity-card-alias">também: {e.aliases.join(", ")}</div>}
      {e.summary && <div className="entity-card-sum">{e.summary}</div>}
      {fields.map((f) => <div key={f.label} className="entity-card-field"><span>{f.label}:</span> {String(f.v).slice(0, 120)}</div>)}
      <button className="entity-card-open" onClick={onOpen}><IconExternalLink size={14} /> Abrir ficha</button>
    </div>
  );
}

export function NodeEditor({
  node, trail, projectId, matcher, nameIndex, focus, onToggleFocus, onSaved, onCited, onOpenEntry,
  reviewComments, activeComment, onCommentClick, apiRef, onAddNote, notes, onActivateNote,
}: {
  node: MNodeFull; trail: string[]; projectId: string; matcher: Matcher; nameIndex: Map<string, NameEntry>;
  focus: boolean; onToggleFocus: () => void;
  onSaved: (n: MNode) => void; onCited: (counts: Map<string, number>, text: string) => void; onOpenEntry: (id: string) => void;
  reviewComments?: ReviewComment[]; activeComment?: string | null; onCommentClick?: (id: string) => void;
  apiRef?: React.MutableRefObject<EditorApi | null>;
  /** "Nota para a IA" no trecho selecionado; devolve se deu certo */
  onAddNote?: (quote: string, note: string, analyze: boolean, position: number) => Promise<boolean>;
  /** comentários (estilo Google Docs) na margem */
  notes?: NotesState; onActivateNote?: (id: string | null) => void;
}) {
  const pageRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const mobileView = useIsMobile();
  const [pageW, setPageW] = useState(0);
  useEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setPageW(el.clientWidth));
    ro.observe(el); setPageW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const commentMode: "margin" | "float" | "sheet" = mobileView ? "sheet" : pageW >= 1040 ? "margin" : "float";
  const activeNote = activeComment?.startsWith(NOTE_PREFIX) ? activeComment.slice(NOTE_PREFIX.length) : null;
  const [title, setTitle] = useState(node.title);
  const [status, setStatus] = useState<MStatus>(node.status);
  const [words, setWords] = useState(node.wordCount);
  const [save, setSave] = useState<SaveState>("idle");
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [card, setCard] = useState<{ id: string; x: number; y: number } | null>(null);
  const matcherRef = useRef(matcher);
  const nodeIdRef = useRef(node.id);
  const timer = useRef<number | null>(null);
  const hideTimer = useRef<number | null>(null);
  const citeTimer = useRef<number | null>(null);
  const pending = useRef(false);
  const flushRef = useRef<() => Promise<void>>(async () => {});
  const citeRef = useRef<(ed: Editor) => void>(() => {});
  const commentsRef = useRef<ReviewComment[]>(reviewComments ?? []);
  const bannedRef = useRef<BannedRule[]>([]);
  const activeRef = useRef<string | null>(activeComment ?? null);
  const marksTimer = useRef<number | null>(null);
  commentsRef.current = reviewComments ?? [];
  activeRef.current = activeComment ?? null;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [2, 3] } }),
      Underline, Highlight, Typography,
      Placeholder.configure({ placeholder: "Comece a escrever… (nomes de fichas e apelidos são reconhecidos sozinhos)" }),
      EntityLinks.configure({ getMatcher: () => matcherRef.current }),
      AiTarget,
      ReviewMarks.configure({ getComments: () => commentsRef.current, getActive: () => activeRef.current }),
      BannedMarks.configure({ getRules: () => bannedRef.current }),
    ],
    content: "",
    onUpdate: ({ editor }) => {
      pending.current = true;
      setSave("dirty");
      setWords(countWords(editor.getText({ blockSeparator: "\n" })));
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flushRef.current(), AUTOSAVE_MS);
      citeRef.current(editor);
      // depois de editar, procura de novo os trechos comentados (o mapeamento cobre o meio-tempo)
      if (commentsRef.current.length) {
        if (marksTimer.current) window.clearTimeout(marksTimer.current);
        marksTimer.current = window.setTimeout(() => { if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(reviewKey, true)); }, 800);
      }
    },
  });

  // ── IA na seleção ──
  const ai = useSelectionAI(editor, projectId, node.id);
  const aiBusy = useRef(false);
  aiBusy.current = !!ai.job?.loading;
  const [aiMenu, setAiMenu] = useState(false);
  const [aiPopTop, setAiPopTop] = useState(0);
  const aiMenuOpen = useRef(false);
  aiMenuOpen.current = aiMenu;
  // telas de toque: sem bolha (briga com o menu nativo de seleção); usa-se o botão IA da barra
  const [touch] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.("(hover: none)").matches);
  // celular: com texto selecionado aparece uma barra com "Comentar" e "IA" (o menu sobre a seleção é do sistema)
  const [touchSel, setTouchSel] = useState(false);
  const [commentSheet, setCommentSheet] = useState(false);
  const [kb, setKb] = useState(0); // altura do teclado (a barra fica logo acima dele)
  useEffect(() => {
    const vv = window.visualViewport;
    if (!touch || !vv) return;
    const upd = () => setKb(Math.max(0, window.innerHeight - (vv.offsetTop + vv.height)));
    vv.addEventListener("resize", upd); vv.addEventListener("scroll", upd); upd();
    return () => { vv.removeEventListener("resize", upd); vv.removeEventListener("scroll", upd); };
  }, [touch]);
  const aiMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!aiMenu) return;
    const h = (e: MouseEvent) => { if (aiMenuRef.current && !aiMenuRef.current.contains(e.target as Node)) setAiMenu(false); };
    window.addEventListener("mousedown", h);
    return () => window.removeEventListener("mousedown", h);
  }, [aiMenu]);
  // expressões banidas do livro: sublinhadas no texto e contadas na barra
  const [bannedCount, setBannedCount] = useState(0);
  useEffect(() => {
    let live = true;
    api.get<{ terms: BannedRule[] }>(`/projects/${projectId}/banned`).then((r) => {
      if (!live || !editor || editor.isDestroyed) return;
      bannedRef.current = r.terms;
      editor.view.dispatch(editor.state.tr.setMeta(bannedKey, true));
      setBannedCount(findBanned(editor.state.doc, r.terms).length);
    }).catch(() => {});
    return () => { live = false; };
  }, [editor, projectId, node.id]);
  useEffect(() => {
    if (!editor) return;
    let t: number | undefined;
    const upd = () => { window.clearTimeout(t); t = window.setTimeout(() => { if (!editor.isDestroyed) setBannedCount(findBanned(editor.state.doc, bannedRef.current).length); }, 400); };
    editor.on("update", upd);
    return () => { editor.off("update", upd); window.clearTimeout(t); };
  }, [editor]);
  const nextBanned = () => {
    if (!editor) return;
    const hits = findBanned(editor.state.doc, bannedRef.current);
    if (!hits.length) return;
    const after = hits.find((h) => h.from > editor.state.selection.to) ?? hits[0];
    editor.chain().focus().setTextSelection({ from: after.from, to: after.to }).scrollIntoView().run();
  };
  // "Guardar como trecho-modelo" (selecionar → Mais)
  const saveSample = editor ? async (why: string, sceneType: string) => {
    const { from, to, empty } = editor.state.selection;
    const excerpt = empty ? "" : editor.state.doc.textBetween(from, to, "\n\n").trim();
    if (excerpt.length < 20) throw new Error("Selecione um trecho maior (pelo menos uma frase).");
    await api.post(`/projects/${projectId}/style-samples`, { title: title || node.title, scene_type: sceneType, excerpt, why });
  } : undefined;
  const runAi = (a: Parameters<typeof ai.start>[0], instruction?: string) => { setAiMenu(false); setCommentSheet(false); ai.start(a, instruction); };
  useEffect(() => {
    if (!editor || !touch) return;
    const upd = () => {
      const { from, to, empty } = editor.state.selection;
      setTouchSel(!empty && editor.state.doc.textBetween(from, to, " ").trim().length > 1);
    };
    editor.on("selectionUpdate", upd);
    return () => { editor.off("selectionUpdate", upd); };
  }, [editor, touch]);
  // nota para a IA no trecho selecionado: salva o texto antes (a análise lê o texto guardado) e desfaz a seleção
  const addNote = onAddNote && editor ? async (note: string, analyze: boolean) => {
    const { from, to, empty } = editor.state.selection;
    const quote = empty ? "" : editor.state.doc.textBetween(from, to, " ").trim();
    if (quote.length < 2) return false;
    const offset = posToOffset(indexDoc(editor.state.doc), from);
    await flushRef.current();
    const ok = await onAddNote(quote, note, analyze, offset);
    if (ok && !editor.isDestroyed) { setAiMenu(false); editor.commands.setTextSelection(to); }
    return ok;
  } : undefined;

  const scheduleCite = useCallback((ed: Editor) => {
    if (citeTimer.current) window.clearTimeout(citeTimer.current);
    citeTimer.current = window.setTimeout(() => onCited(citedEntities(ed.state), ed.getText({ blockSeparator: "\n" })), 300);
  }, [onCited]);

  const flush = useCallback(async () => {
    if (!editor || !pending.current) return;
    if (timer.current) { window.clearTimeout(timer.current); timer.current = null; }
    pending.current = false;
    const id = nodeIdRef.current;
    setSave("saving");
    try {
      const r = await api.patch<{ node: MNode }>(`/manuscript/nodes/${id}`, { body: editor.getJSON() });
      if (nodeIdRef.current === id) { setSave("saved"); setSavedAt(new Date()); }
      onSaved(r.node);
    } catch {
      pending.current = true;
      if (nodeIdRef.current === id) setSave("error");
    }
  }, [editor, onSaved]);
  flushRef.current = flush;
  citeRef.current = scheduleCite;

  // carrega o nó no editor (salvando antes o que estava pendente)
  useEffect(() => {
    if (!editor) return;
    nodeIdRef.current = node.id;
    const body = node.body as { type?: string } | null;
    editor.commands.setContent(body && body.type === "doc" ? (body as object) : "", false);
    editor.commands.focus("end");
    setTitle(node.title); setStatus(node.status); setWords(node.wordCount); setSave("idle"); setSavedAt(null);
    scheduleCite(editor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, node.id]);

  // comentários da revisão mudaram → remarca o texto
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(reviewKey, true));
  }, [editor, reviewComments, activeComment]);

  // ações que o painel de revisão usa no editor
  useEffect(() => {
    if (!apiRef) return;
    const locate = (c: ReviewComment) => (editor && c.quote ? findQuote(indexDoc(editor.state.doc), c.quote, c.position) : null);
    apiRef.current = {
      flush: () => flushRef.current(),
      focusComment: (c) => {
        const r = locate(c);
        if (!editor || !r) return false;
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, r.from, r.to)).scrollIntoView());
        const el = editor.view.domAtPos(r.from).node as HTMLElement;
        (el.nodeType === 1 ? el : el.parentElement)?.scrollIntoView({ block: "center", behavior: "smooth" });
        return true;
      },
      replaceComment: (c, text) => {
        const r = locate(c);
        if (!editor || !r) return false;
        editor.view.dispatch(editor.state.tr.insertText(text, r.from, r.to).scrollIntoView());
        return true;
      },
    };
    return () => { if (apiRef.current) apiRef.current = null; };
  }, [editor, apiRef]);

  // índice de nomes mudou → redecora
  useEffect(() => {
    matcherRef.current = matcher;
    if (editor) { editor.view.dispatch(editor.state.tr.setMeta(entityLinksKey, { refresh: true })); scheduleCite(editor); }
  }, [matcher, editor, scheduleCite]);

  // salva ao sair da página / trocar de nó / desmontar
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (pending.current) { void flush(); e.preventDefault(); } };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [flush]);
  useEffect(() => () => { void flush(); }, [flush, node.id]);

  // Ctrl/⌘+S salva na hora
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); pending.current = true; void flush(); } };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [flush]);

  async function saveMeta(patch: Record<string, unknown>) {
    try { const r = await api.patch<{ node: MNode }>(`/manuscript/nodes/${node.id}`, patch); onSaved(r.node); } catch { setSave("error"); }
  }

  // ── mini-ficha (hover no desktop, toque no celular; Ctrl/⌘+clique abre a ficha) ──
  const linkAt = (t: EventTarget | null) => (t instanceof HTMLElement ? t.closest<HTMLElement>(".entity-link") : null);
  const showCard = (el: HTMLElement) => {
    const id = el.dataset.entryId;
    if (!id || !nameIndex.has(id)) return;
    const r = el.getBoundingClientRect();
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    setCard({ id, x: r.left, y: r.bottom + 6 });
  };
  const hideSoon = () => { if (hideTimer.current) window.clearTimeout(hideTimer.current); hideTimer.current = window.setTimeout(() => setCard(null), 260); };
  const onOver = (e: RMouseEvent) => { const el = linkAt(e.target); if (el) showCard(el); };
  const onOut = (e: RMouseEvent) => { if (linkAt(e.target)) hideSoon(); };
  const onClick = (e: RMouseEvent) => {
    const mark = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>(".rv-mark") : null;
    if (mark?.dataset.commentId && onCommentClick && !(e.metaKey || e.ctrlKey) && editor?.state.selection.empty) {
      onCommentClick(mark.dataset.commentId);
    } else if (activeNote && onActivateNote && e.target instanceof HTMLElement && e.target.closest(".ms-prose")) {
      onActivateNote(null); // clicou no texto fora do trecho comentado: fecha o comentário, como no Google Docs
    }
    const el = linkAt(e.target);
    if (!el?.dataset.entryId) return;
    if (e.metaKey || e.ctrlKey) { e.preventDefault(); setCard(null); onOpenEntry(el.dataset.entryId); return; }
    if (editor?.state.selection.empty) showCard(el);
  };

  const target = node.wordTarget ?? 0;
  const pct = target ? Math.min(100, Math.round((words / target) * 100)) : 0;
  const cardEntry = card ? nameIndex.get(card.id) : null;

  return (
    <div className={`ms-editor${focus ? " focus" : ""}`}>
      <div className="ms-editor-head">
        <div className="ms-crumbs muted">{trail.join(" › ")}{trail.length ? " › " : ""}{KIND_LABEL[node.kind]}</div>
        <input className="ms-title" value={title} placeholder="Título"
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => { if (title.trim() && title !== node.title) void saveMeta({ title: title.trim() }); }}
          onKeyDown={(e) => { if (e.key === "Enter") { (e.target as HTMLInputElement).blur(); editor?.commands.focus("start"); } }} />
        <div className="ms-meta">
          <select value={status} onChange={(e) => { const s = e.target.value as MStatus; setStatus(s); void saveMeta({ status: s }); }}
            className="ms-status" style={{ borderColor: STATUS_META[status].color, color: STATUS_META[status].color }}>
            {(Object.keys(STATUS_META) as MStatus[]).map((s) => <option key={s} value={s}>{STATUS_META[s].label}</option>)}
          </select>
          <span className="ms-words">{fmt(words)} palavras{target ? ` de ${fmt(target)}` : ""}</span>
          {bannedCount > 0 && (
            <button className="bn-count" onClick={nextBanned} title="Expressões banidas neste texto (página Agentes). Clique para ir à próxima.">
              {bannedCount} {bannedCount === 1 ? "expressão banida" : "expressões banidas"}
            </button>
          )}
          {target > 0 && <span className="ms-progress"><span style={{ width: `${pct}%` }} /></span>}
          <span className="grow" />
          <span className={`ms-save ${save}`} title={savedAt ? `salvo às ${savedAt.toLocaleTimeString("pt-BR")}` : ""}>
            {save === "saving" && <><IconCloudUpload size={15} /> salvando…</>}
            {save === "dirty" && <><IconCloudUpload size={15} /> editando…</>}
            {save === "saved" && <><IconCloudCheck size={15} /> salvo</>}
            {save === "error" && <button onClick={() => { pending.current = true; void flush(); }} className="ms-save-retry"><IconAlertTriangle size={15} /> não salvou — tentar de novo</button>}
          </span>
          <button className="ms-tool hide-mobile" onClick={onToggleFocus} title={focus ? "sair do modo foco" : "modo foco (esconde as laterais)"}>
            {focus ? <IconMinimize size={16} /> : <IconMaximize size={16} />}
          </button>
        </div>
        {editor && (
          <Toolbar editor={editor} extra={
            <div className="ai-tool-wrap" ref={aiMenuRef}>
              <button type="button" className={`ms-tool ai-tool${aiMenu ? " on" : ""}`} title="IA no texto: selecione um trecho, ou continue a partir do cursor"
                onMouseDown={(e) => { e.preventDefault(); setAiPopTop(e.currentTarget.getBoundingClientRect().bottom + 4); setAiMenu((v) => !v); }}>
                <IconSparkles size={16} /> <span>IA</span>
              </button>
              {aiMenu && (
                <div className="ai-tool-pop" style={{ "--ai-pop-top": `${aiPopTop}px` } as React.CSSProperties}>
                  <AiActions hasSelection={!editor.state.selection.empty} onRun={runAi} onNote={addNote} onSample={saveSample} />
                </div>
              )}
            </div>
          } />
        )}
      </div>

      <div className="ms-page" ref={pageRef} onMouseOver={onOver} onMouseOut={onOut} onClick={onClick}>
        <div className={`ms-sheet${commentMode === "margin" && notes?.notes.length ? " with-margin" : ""}`} ref={sheetRef}>
          <EditorContent editor={editor} className="ms-prose" />
          {notes && onActivateNote && (commentMode !== "margin" || notes.notes.length > 0) && (
            <CommentsLayer editor={editor} sheetRef={sheetRef} notes={notes} activeId={activeNote} onActivate={onActivateNote} mode={commentMode} />
          )}
        </div>
        {editor && !touch && (
          <BubbleMenu editor={editor} pluginKey="aiBubble" updateDelay={150}
            tippyOptions={{ duration: 120, placement: "top-start", maxWidth: "none", zIndex: 60 }}
            shouldShow={({ editor: ed, state }) => {
              const { from, to, empty } = state.selection;
              return ed.isEditable && !empty && !aiBusy.current && !aiMenuOpen.current && state.doc.textBetween(from, to, " ").trim().length > 1;
            }}>
            <AiActions hasSelection compact onRun={runAi} onNote={addNote} onSample={saveSample} />
          </BubbleMenu>
        )}
      </div>

      {editor && touch && touchSel && !commentSheet && !aiMenu && !ai.job && (
        <div className="ms-selbar" style={{ bottom: kb + 12 }} onMouseDown={(e) => e.preventDefault()} onTouchStart={(e) => e.preventDefault()}>
          {addNote && <button onTouchEnd={(e) => { e.preventDefault(); setCommentSheet(true); }} onClick={() => setCommentSheet(true)}><IconMessagePlus size={18} /> Comentar</button>}
          <button onTouchEnd={(e) => { e.preventDefault(); setAiPopTop(150); setAiMenu(true); }} onClick={() => { setAiPopTop(150); setAiMenu(true); }}><IconSparkles size={17} /> IA</button>
        </div>
      )}
      {editor && touch && commentSheet && addNote && (
        <div className="ms-cmsheet" style={{ bottom: kb }}>
          <AiActions hasSelection onRun={runAi} startNoting onNoteClose={() => setCommentSheet(false)}
            onNote={async (t, analyze) => { const ok = await addNote(t, analyze); if (ok) setCommentSheet(false); return ok; }} />
        </div>
      )}

      {ai.job && editor && <AiPanel editor={editor} job={ai.job} onRetry={ai.retry} onClose={ai.close} />}

      {card && cardEntry && (
        <EntityCard e={cardEntry} x={card.x} y={card.y}
          onEnter={() => { if (hideTimer.current) window.clearTimeout(hideTimer.current); }}
          onLeave={hideSoon}
          onOpen={() => { setCard(null); onOpenEntry(card.id); }} />
      )}
    </div>
  );
}
