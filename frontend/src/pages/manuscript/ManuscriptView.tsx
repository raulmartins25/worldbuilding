// Área "Manuscrito": estrutura (esquerda) · editor (centro) · contexto da cena (direita).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { IconLayoutSidebarLeftExpand, IconLayoutSidebarRightExpand, IconFileText } from "@tabler/icons-react";
import { api } from "../../lib/api";
import { useIsMobile } from "../../lib/useIsMobile";
import { buildMatcher, type NameEntry } from "../../lib/entityLinks";
import { KIND_LABEL, type Book, type MNode, type MNodeFull } from "../../lib/manuscript";
import { Binder } from "./Binder";
import { NodeEditor } from "./NodeEditor";
import { SidePanel, type PanelTab } from "./SidePanel";
import { ReviewPanel, type EditorApi } from "./ReviewPanel";
import { useReview } from "./useReview";
import { useNotes, noteMarks } from "./useNotes";
import { EntryDrawer } from "../EntryDrawer";

export function ManuscriptView({ projectId }: { projectId: string }) {
  const { nodeId } = useParams();
  const navigate = useNavigate();
  const mobile = useIsMobile(980);

  const [books, setBooks] = useState<Book[]>([]);
  const [nodes, setNodes] = useState<MNode[]>([]);
  const [bookId, setBookId] = useState<string | null>(null);
  const [current, setCurrent] = useState<MNodeFull | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [entries, setEntries] = useState<NameEntry[]>([]);
  const [cited, setCited] = useState<Map<string, number>>(new Map());
  const [text, setText] = useState("");
  const [drawer, setDrawer] = useState<string | null>(null);
  const [focus, setFocus] = useState(false);
  const [showBinder, setShowBinder] = useState(false);
  const [showPanel, setShowPanel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rev, setRev] = useState(0); // força recarregar o editor (ex.: após restaurar versão)
  const [panelTab, setPanelTab] = useState<PanelTab>("cena");
  const [activeComment, setActiveComment] = useState<string | null>(null);
  const editorApi = useRef<EditorApi | null>(null);
  const review = useReview(current?.id ?? null);
  useEffect(() => { setActiveComment(null); }, [current?.id]);
  const notes = useNotes(current?.id ?? null, review.reload);
  // terminou uma análise/revisão → as notas mudam de estado (analisada/resolvida)
  const runStatus = review.run?.status;
  useEffect(() => { if (runStatus && runStatus !== "running") void notes.reload(); }, [runStatus]); // eslint-disable-line react-hooks/exhaustive-deps
  const marks = useMemo(() => [...review.comments, ...noteMarks(notes.notes)], [review.comments, notes.notes]);
  const addNote = useCallback(async (quote: string, note: string, analyze: boolean) => {
    const n = await notes.add(quote, note);
    if (!n) return false;
    setPanelTab("revisao");
    if (analyze) await notes.analyze([n.id]);
    return true;
  }, [notes]);
  const openComments = useMemo(() => review.comments.filter((c) => c.status === "open"), [review.comments]);
  const onCommentClick = useCallback((id: string) => {
    setActiveComment(id); setPanelTab("revisao");
    if (mobile) setShowPanel(true);
  }, [mobile]);

  const go = useCallback((id: string | null, replace = false) => {
    navigate(`/worlds/${projectId}/manuscrito${id ? `/${id}` : ""}`, { replace });
  }, [navigate, projectId]);

  const loadTree = useCallback(async () => {
    try {
      const r = await api.get<{ books: Book[]; nodes: MNode[] }>(`/projects/${projectId}/manuscript`);
      setBooks(r.books); setNodes(r.nodes); setLoaded(true);
      setBookId((b) => (b && r.books.some((x) => x.id === b) ? b : r.books[0]?.id ?? null));
      return r;
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); return null; }
  }, [projectId]);

  const loadIndex = useCallback(async () => {
    try { const r = await api.get<{ entries: NameEntry[] }>(`/projects/${projectId}/entries/index`); setEntries(r.entries); } catch { /* sem índice, sem links */ }
  }, [projectId]);

  useEffect(() => { void loadTree(); void loadIndex(); }, [loadTree, loadIndex]);
  useEffect(() => {
    const h = () => { void loadIndex(); };
    window.addEventListener("loregrid:refresh", h);
    return () => window.removeEventListener("loregrid:refresh", h);
  }, [loadIndex]);

  // sem nó na URL → volta ao último aberto, ou abre o primeiro capítulo/cena do livro
  const lastKey = `loregrid:lastNode:${projectId}`;
  useEffect(() => {
    if (!loaded || nodeId || !bookId) return;
    let last: string | null = null;
    try { last = localStorage.getItem(lastKey); } catch { /* sem storage */ }
    const lastNode = last ? nodes.find((n) => n.id === last && n.bookId === bookId) : undefined;
    const first = lastNode ?? [...nodes].filter((n) => n.bookId === bookId && n.kind !== "part").sort((a, b) => a.position - b.position)[0];
    if (first) go(first.id, true);
  }, [loaded, nodeId, bookId, nodes, go, lastKey]);
  useEffect(() => { if (nodeId) { try { localStorage.setItem(lastKey, nodeId); } catch { /* sem storage */ } } }, [nodeId, lastKey]);

  // carrega o nó selecionado
  useEffect(() => {
    if (!nodeId) { setCurrent(null); return; }
    let alive = true;
    api.get<{ node: MNodeFull }>(`/manuscript/nodes/${nodeId}`)
      .then((r) => { if (alive) { setCurrent(r.node); setBookId(r.node.bookId); } })
      .catch(() => { if (alive) { setCurrent(null); go(null, true); } });
    return () => { alive = false; };
  }, [nodeId, go]);

  const matcher = useMemo(() => buildMatcher(entries), [entries]);
  const nameIndex = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);

  const trail = useMemo(() => {
    if (!current) return [];
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const out: string[] = [];
    for (let p = current.parentId ? byId.get(current.parentId) : undefined; p; p = p.parentId ? byId.get(p.parentId) : undefined) out.unshift(p.title);
    const book = books.find((b) => b.id === current.bookId);
    if (book) out.unshift(book.title);
    return out;
  }, [current, nodes, books]);

  const onSaved = useCallback((n: MNode) => {
    setNodes((list) => list.map((x) => (x.id === n.id ? { ...x, ...n } : x)));
    setCurrent((c) => (c && c.id === n.id ? { ...c, ...n } : c));
  }, []);
  const onCited = useCallback((counts: Map<string, number>, t: string) => { setCited(counts); setText(t); }, []);
  const openEntry = useCallback((id: string) => { setDrawer(id); setShowPanel(false); }, []);

  const onChanged = useCallback(async (selectId?: string) => {
    const r = await loadTree();
    if (selectId) { go(selectId); setShowBinder(false); return; }
    if (r && nodeId && !r.nodes.some((n) => n.id === nodeId)) go(null, true); // o nó aberto foi apagado
  }, [loadTree, go, nodeId]);

  const binder = (
    <Binder projectId={projectId} books={books} nodes={nodes} bookId={bookId} selectedId={current?.id ?? null}
      onSelectBook={(id) => { setBookId(id); go(null); }}
      onSelect={(id) => { go(id); setShowBinder(false); }}
      onChanged={onChanged} />
  );
  const panel = current && (
    <SidePanel node={current} projectId={projectId} entries={entries} nameIndex={nameIndex} cited={cited} text={text} matcher={matcher}
      onSaved={onSaved} onOpenEntry={openEntry} onEntryCreated={() => void loadIndex()}
      onRestored={(n) => { setCurrent({ ...n }); onSaved(n); setRev((r) => r + 1); }}
      onClose={mobile ? () => setShowPanel(false) : undefined}
      tab={panelTab} onTab={setPanelTab} reviewCount={openComments.length + notes.notes.filter((n) => n.status === "open").length}
      reviewSlot={
        <ReviewPanel nodeId={current.id} review={review} notes={notes} activeId={activeComment} editorApi={editorApi}
          onActivate={(id) => { setActiveComment(id); if (mobile && id) setShowPanel(false); }} />
      } />
  );

  if (error) return <div className="ms-empty"><p>Não consegui abrir o manuscrito: {error}</p><button onClick={() => { setError(null); void loadTree(); }}>Tentar de novo</button></div>;

  return (
    <div className={`ms-layout${focus ? " focus" : ""}${mobile ? " mobile" : ""}`}>
      {!mobile && !focus && <aside className="ms-left">{binder}</aside>}

      <section className="ms-center">
        {mobile && (
          <div className="ms-mobilebar">
            <button onClick={() => setShowBinder(true)}><IconLayoutSidebarLeftExpand size={17} /> Estrutura</button>
            <span className="grow" />
            {current && <button onClick={() => setShowPanel(true)}>Nesta cena <IconLayoutSidebarRightExpand size={17} /></button>}
          </div>
        )}
        {current ? (
          <NodeEditor key={`${current.id}:${rev}`} node={current} trail={trail} projectId={projectId} matcher={matcher} nameIndex={nameIndex}
            focus={focus} onToggleFocus={() => setFocus((f) => !f)} onSaved={onSaved} onCited={onCited} onOpenEntry={openEntry}
            reviewComments={marks} activeComment={activeComment} onCommentClick={onCommentClick} apiRef={editorApi} onAddNote={addNote} />
        ) : (
          <div className="ms-empty">
            <IconFileText size={40} color="var(--muted)" />
            <h3>{loaded ? "Escolha ou crie um capítulo" : "Abrindo o manuscrito…"}</h3>
            {loaded && <p className="muted">Use a estrutura à {mobile ? "esquerda (botão Estrutura)" : "esquerda"} para criar partes, {KIND_LABEL.chapter.toLowerCase()}s e cenas.</p>}
          </div>
        )}
        {drawer && <EntryDrawer entryId={drawer} projectId={projectId} onClose={() => { setDrawer(null); void loadIndex(); }} />}
      </section>

      {!mobile && !focus && current && <aside className="ms-right">{panel}</aside>}

      {mobile && showBinder && (
        <div className="ms-overlay" onClick={() => setShowBinder(false)}>
          <div className="ms-overlay-left" onClick={(e) => e.stopPropagation()}>{binder}</div>
        </div>
      )}
      {mobile && showPanel && current && (
        <div className="ms-overlay" onClick={() => setShowPanel(false)}>
          <div className="ms-overlay-right" onClick={(e) => e.stopPropagation()}>{panel}</div>
        </div>
      )}
    </div>
  );
}
