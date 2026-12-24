// Estrutura do manuscrito: livro → partes → capítulos → cenas, com arrastar e soltar.
import { Link } from "react-router-dom";
import { Fragment, useEffect, useMemo, useState, type DragEvent } from "react";
import {
  IconChevronDown, IconChevronRight, IconFolder, IconFileText, IconMovie, IconPlus, IconDots, IconSparkles,
  IconPencil, IconTrash, IconBook, IconArrowUp, IconArrowDown, IconLayoutList, IconLoader2,
} from "@tabler/icons-react";
import { api } from "../../lib/api";
import {
  ALLOWED_PARENT, CHILD_KIND, KIND_LABEL, NEW_LABEL, STATUS_META, childrenOf, fmt, totalWords,
  type Book, type MKind, type MNode,
} from "../../lib/manuscript";

const ICON: Record<MKind, typeof IconFolder> = { part: IconFolder, chapter: IconFileText, scene: IconMovie };

type Zone = "before" | "after" | "inside";
interface DropTarget { id: string; zone: Zone; }

export function Binder({
  projectId, books, nodes, bookId, selectedId, onSelectBook, onSelect, onChanged,
}: {
  projectId: string; books: Book[]; nodes: MNode[]; bookId: string | null; selectedId: string | null;
  onSelectBook: (id: string) => void; onSelect: (id: string) => void; onChanged: (selectId?: string) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const book = books.find((b) => b.id === bookId) ?? null;
  const roots = useMemo(() => (bookId ? childrenOf(nodes, bookId, null) : []), [nodes, bookId]);
  const bookWords = roots.reduce((s, r) => s + totalWords(nodes, r.id), 0);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  // capítulos planejados no Roteiro que ainda não têm texto
  const [planned, setPlanned] = useState<{ id: string; number: number; title: string; ready: boolean; inProgress: boolean; scenes: number; job_id: string | null }[]>([]);
  useEffect(() => {
    api.get<{ chapters: typeof planned }>(`/projects/${projectId}/outline/planned`).then((r) => setPlanned(r.chapters)).catch(() => setPlanned([]));
  }, [projectId, nodes.length]);

  const fail = (e: unknown) => { setErr(e instanceof Error ? e.message : String(e)); setTimeout(() => setErr(null), 5000); };

  async function add(kind: MKind, parentId: string | null) {
    if (!bookId) return;
    setMenu(null);
    try {
      const r = await api.post<{ node: MNode }>(`/projects/${projectId}/manuscript/nodes`, { bookId, parentId, kind, title: NEW_LABEL[kind] });
      if (parentId) setCollapsed((c) => { const n = new Set(c); n.delete(parentId); return n; });
      onChanged(r.node.id);
      setRenaming(r.node.id); setRenameText(r.node.title);
    } catch (e) { fail(e); }
  }

  async function rename(id: string) {
    const t = renameText.trim();
    setRenaming(null);
    if (!t || t === byId.get(id)?.title) return;
    try { await api.patch(`/manuscript/nodes/${id}`, { title: t }); onChanged(); } catch (e) { fail(e); }
  }

  async function shift(n: MNode, delta: -1 | 1) {
    setMenu(null);
    const sibs = childrenOf(nodes, n.bookId, n.parentId);
    const i = sibs.findIndex((x) => x.id === n.id);
    const j = i + delta;
    if (j < 0 || j >= sibs.length) return;
    try { await api.post(`/manuscript/nodes/${n.id}/move`, { parentId: n.parentId, index: j }); onChanged(); } catch (e) { fail(e); }
  }

  async function remove(n: MNode) {
    setMenu(null);
    const kids = nodes.filter((x) => x.parentId === n.id).length;
    const extra = kids ? ` e tudo o que está dentro dele (${kids} ${kids === 1 ? "item" : "itens"})` : "";
    if (!confirm(`Apagar "${n.title}"${extra}? As versões salvas também somem. Não dá para desfazer.`)) return;
    try { await api.del(`/manuscript/nodes/${n.id}`); onChanged(); } catch (e) { fail(e); }
  }

  async function addBook() {
    const title = prompt("Título do novo livro:", `Livro ${books.length + 1}`);
    if (!title?.trim()) return;
    try { const r = await api.post<{ book: Book }>(`/projects/${projectId}/books`, { title: title.trim() }); onSelectBook(r.book.id); onChanged(); } catch (e) { fail(e); }
  }
  async function renameBook() {
    if (!book) return;
    const title = prompt("Título do livro:", book.title);
    if (!title?.trim() || title === book.title) return;
    try { await api.patch(`/books/${book.id}`, { title: title.trim() }); onChanged(); } catch (e) { fail(e); }
  }
  async function deleteBook() {
    if (!book) return;
    if (!confirm(`Apagar o livro "${book.title}" com todos os capítulos e cenas? Não dá para desfazer.`)) return;
    try { await api.del(`/books/${book.id}`); const other = books.find((b) => b.id !== book.id); if (other) onSelectBook(other.id); onChanged(); } catch (e) { fail(e); }
  }

  // ── arrastar e soltar ──
  function canDrop(dragged: MNode, target: MNode, zone: Zone): boolean {
    if (dragged.id === target.id) return false;
    // não soltar dentro de si mesmo
    for (let p: MNode | undefined = target; p; p = p.parentId ? byId.get(p.parentId) : undefined) if (p.id === dragged.id) return false;
    const parentKind = zone === "inside" ? target.kind : target.parentId ? byId.get(target.parentId)?.kind ?? null : null;
    return ALLOWED_PARENT[dragged.kind].includes(parentKind ?? null);
  }
  function onDragOver(e: DragEvent, target: MNode) {
    const dragged = dragId ? byId.get(dragId) : null;
    if (!dragged) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const y = (e.clientY - rect.top) / rect.height;
    const container = !!CHILD_KIND[target.kind];
    let zone: Zone = y < 0.5 ? "before" : "after";
    if (container && y > 0.28 && y < 0.72) zone = "inside";
    if (!canDrop(dragged, target, zone)) {
      // tenta a alternativa mais próxima
      const alt: Zone[] = zone === "inside" ? ["after", "before"] : ["inside"];
      const ok = alt.find((z) => canDrop(dragged, target, z));
      if (!ok) { setDrop(null); return; }
      zone = ok;
    }
    e.preventDefault();
    if (drop?.id !== target.id || drop.zone !== zone) setDrop({ id: target.id, zone });
  }
  async function onDrop(e: DragEvent) {
    e.preventDefault();
    const d = drop, id = dragId;
    setDrop(null); setDragId(null);
    if (!d || !id) return;
    const target = byId.get(d.id)!;
    let parentId: string | null, index: number;
    if (d.zone === "inside") { parentId = target.id; index = 0; }
    else {
      parentId = target.parentId;
      const sibs = childrenOf(nodes, target.bookId, parentId).filter((s) => s.id !== id);
      index = sibs.findIndex((s) => s.id === target.id) + (d.zone === "after" ? 1 : 0);
    }
    try { await api.post(`/manuscript/nodes/${id}/move`, { parentId, index }); onChanged(); } catch (er) { fail(er); }
  }

  const renderRow = (n: MNode, depth: number) => {
    const Icon = ICON[n.kind];
    const kids = childrenOf(nodes, n.bookId, n.id);
    const open = !collapsed.has(n.id);
    const sel = n.id === selectedId;
    const childKind = CHILD_KIND[n.kind];
    const words = kids.length ? totalWords(nodes, n.id) : n.wordCount;
    const dz = drop?.id === n.id ? drop.zone : null;
    return (
      <Fragment key={n.id}>
        <div
          className={`binder-row${sel ? " sel" : ""}${dz ? ` drop-${dz}` : ""}${dragId === n.id ? " dragging" : ""}`}
          style={{ paddingLeft: 6 + depth * 14 }}
          draggable={renaming !== n.id}
          onDragStart={(e) => { setDragId(n.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", n.id); }}
          onDragEnd={() => { setDragId(null); setDrop(null); }}
          onDragOver={(e) => onDragOver(e, n)}
          onDragLeave={() => { if (drop?.id === n.id) setDrop(null); }}
          onDrop={onDrop}
          onClick={() => { if (renaming !== n.id) onSelect(n.id); }}
          onDoubleClick={() => { setRenaming(n.id); setRenameText(n.title); }}
          title={`${KIND_LABEL[n.kind]} · ${STATUS_META[n.status].label} · ${fmt(words)} palavras`}
        >
          <button className="binder-caret" onClick={(e) => { e.stopPropagation(); setCollapsed((c) => { const x = new Set(c); if (x.has(n.id)) x.delete(n.id); else x.add(n.id); return x; }); }}
            style={{ visibility: kids.length ? "visible" : "hidden" }} aria-label={open ? "recolher" : "expandir"}>
            {open ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
          </button>
          <Icon size={15} className="binder-icon" />
          {renaming === n.id ? (
            <input autoFocus value={renameText} onChange={(e) => setRenameText(e.target.value)} onClick={(e) => e.stopPropagation()}
              onBlur={() => rename(n.id)} onKeyDown={(e) => { if (e.key === "Enter") rename(n.id); if (e.key === "Escape") setRenaming(null); }}
              className="binder-rename" />
          ) : (
            <span className="binder-title">{n.title || NEW_LABEL[n.kind]}</span>
          )}
          <span className="binder-words">{words ? fmt(words) : ""}</span>
          <span className="binder-dot" style={{ background: STATUS_META[n.status].color }} />
          <button className="binder-more" onClick={(e) => { e.stopPropagation(); setMenu(menu === n.id ? null : n.id); }} aria-label="ações">
            <IconDots size={14} />
          </button>
          {menu === n.id && (
            <div className="binder-menu" onClick={(e) => e.stopPropagation()}>
              {childKind && <button onClick={() => add(childKind, n.id)}><IconPlus size={14} /> {NEW_LABEL[childKind]} aqui dentro</button>}
              <button onClick={() => { setMenu(null); setRenaming(n.id); setRenameText(n.title); }}><IconPencil size={14} /> Renomear</button>
              {(() => { const sibs = childrenOf(nodes, n.bookId, n.parentId); const i = sibs.findIndex((x) => x.id === n.id); return (<>
                {i > 0 && <button onClick={() => shift(n, -1)}><IconArrowUp size={14} /> Mover para cima</button>}
                {i < sibs.length - 1 && <button onClick={() => shift(n, 1)}><IconArrowDown size={14} /> Mover para baixo</button>}
              </>); })()}
              <button onClick={() => remove(n)} className="danger"><IconTrash size={14} /> Apagar</button>
            </div>
          )}
        </div>
        {open && kids.map((k) => renderRow(k, depth + 1))}
      </Fragment>
    );
  };

  return (
    <div className="binder" onClick={() => setMenu(null)}>
      <div className="binder-book">
        <IconBook size={16} color="var(--accent)" />
        <select value={bookId ?? ""} onChange={(e) => { if (e.target.value === "__new") void addBook(); else onSelectBook(e.target.value); }}>
          {books.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
          <option value="__new">＋ Novo livro…</option>
        </select>
        <button className="binder-icon-btn" onClick={renameBook} title="renomear livro"><IconPencil size={14} /></button>
        {books.length > 1 && <button className="binder-icon-btn" onClick={deleteBook} title="apagar livro"><IconTrash size={14} /></button>}
      </div>
      <div className="binder-total muted">{fmt(bookWords)} palavras no livro</div>

      <div className="binder-tree">
        {roots.length === 0 && <div className="binder-empty muted">Nenhum capítulo ainda. Comece pelo botão abaixo.</div>}
        {roots.map((n) => renderRow(n, 0))}
        {planned.length > 0 && (
          <div className="binder-planned">
            <div className="binder-planned-head"><IconLayoutList size={13} /> Planejados no Roteiro</div>
            {planned.map((p) => (
              <Link key={p.id} className="binder-row planned" style={{ paddingLeft: 6 }}
                to={p.inProgress && p.job_id ? `/worlds/${projectId}/manuscrito/novo-capitulo/${p.job_id}` : `/worlds/${projectId}/criacao/roteiro?aba=capitulos&cap=${p.number}`}
                title={p.inProgress ? "Sendo escrito agora" : p.ready ? "Roteiro aprovado: pronto para escrever" : p.scenes ? "Roteiro das cenas ainda não aprovado" : "Ainda sem roteiro de cenas"}>
                <span className="binder-caret" style={{ visibility: "hidden" }} />
                {p.inProgress ? <IconLoader2 size={15} className="binder-icon spin" /> : <IconFileText size={15} className="binder-icon" />}
                <span className="binder-title">{p.number}. {p.title}</span>
                <span className={`binder-plan-tag${p.ready ? " ready" : ""}`}>{p.inProgress ? "escrevendo" : p.ready ? "pronto" : p.scenes ? "roteiro" : "planejado"}</span>
              </Link>
            ))}
          </div>
        )}
      </div>

      {err && <div className="binder-err">{err}</div>}
      <Link className="binder-next" to={`/worlds/${projectId}/manuscrito/novo-capitulo${selectedId ? `?depois=${selectedId}` : ""}`}>
        <IconSparkles size={15} /> Próximo capítulo com IA
      </Link>
      <div className="binder-add">
        <button onClick={() => add("chapter", null)}><IconPlus size={14} /> Capítulo</button>
        <button onClick={() => add("part", null)}><IconPlus size={14} /> Parte</button>
      </div>
      <div className="binder-hint muted"><span className="hide-touch">Arraste para reorganizar · duplo clique renomeia · </span>⋯ para mover e renomear</div>
    </div>
  );
}
