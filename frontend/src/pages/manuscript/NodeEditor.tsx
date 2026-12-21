// Editor de um capítulo/cena: texto rico, salvamento automático e nomes ligados às fichas.
import { useCallback, useEffect, useRef, useState, type MouseEvent as RMouseEvent } from "react";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Highlight from "@tiptap/extension-highlight";
import Placeholder from "@tiptap/extension-placeholder";
import Typography from "@tiptap/extension-typography";
import {
  IconBold, IconItalic, IconUnderline, IconStrikethrough, IconH2, IconH3, IconQuote, IconList,
  IconListNumbers, IconSeparator, IconHighlight, IconArrowBackUp, IconArrowForwardUp, IconMaximize,
  IconMinimize, IconCloudCheck, IconCloudUpload, IconAlertTriangle, IconExternalLink,
} from "@tabler/icons-react";
import { api } from "../../lib/api";
import { EntityLinks, citedEntities, entityLinksKey, type Matcher, type NameEntry } from "../../lib/entityLinks";
import { KIND_LABEL, STATUS_META, countWords, fmt, type MNode, type MNodeFull, type MStatus } from "../../lib/manuscript";
import { typeMeta, STATUS_LABEL } from "../../lib/entryTypes";
import { EntryIcon } from "../../lib/EntryIcon";
import { TYPE_TEMPLATES } from "../../lib/templates";
import type { EntryType } from "../../lib/types";

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";
const AUTOSAVE_MS = 1200;

function Tool({ on, active, title, children, disabled }: { on: () => void; active?: boolean; title: string; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button type="button" title={title} aria-label={title} disabled={disabled} className={`ms-tool${active ? " on" : ""}`}
      onMouseDown={(e) => { e.preventDefault(); on(); }}>{children}</button>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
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
}: {
  node: MNodeFull; trail: string[]; projectId: string; matcher: Matcher; nameIndex: Map<string, NameEntry>;
  focus: boolean; onToggleFocus: () => void;
  onSaved: (n: MNode) => void; onCited: (counts: Map<string, number>, text: string) => void; onOpenEntry: (id: string) => void;
}) {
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
  void projectId;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [2, 3] } }),
      Underline, Highlight, Typography,
      Placeholder.configure({ placeholder: "Comece a escrever… (nomes de fichas e apelidos são reconhecidos sozinhos)" }),
      EntityLinks.configure({ getMatcher: () => matcherRef.current }),
    ],
    content: "",
    onUpdate: ({ editor }) => {
      pending.current = true;
      setSave("dirty");
      setWords(countWords(editor.getText({ blockSeparator: "\n" })));
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flushRef.current(), AUTOSAVE_MS);
      citeRef.current(editor);
    },
  });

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
        {editor && <Toolbar editor={editor} />}
      </div>

      <div className="ms-page" onMouseOver={onOver} onMouseOut={onOut} onClick={onClick}>
        <EditorContent editor={editor} className="ms-prose" />
      </div>

      {card && cardEntry && (
        <EntityCard e={cardEntry} x={card.x} y={card.y}
          onEnter={() => { if (hideTimer.current) window.clearTimeout(hideTimer.current); }}
          onLeave={hideSoon}
          onOpen={() => { setCard(null); onOpenEntry(card.id); }} />
      )}
    </div>
  );
}
