// Painel lateral do manuscrito: contexto da cena (fichas citadas, POV, local, quando, nomes sem ficha, notas) e versões.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { IconHistory, IconRestore, IconEye, IconDeviceFloppy, IconPlus, IconX, IconChecklist, IconSchool, IconLoader2 } from "@tabler/icons-react";
import { Link } from "react-router-dom";
import { api } from "../../lib/api";
import { unknownNames, type Matcher, type NameEntry } from "../../lib/entityLinks";
import { typeMeta } from "../../lib/entryTypes";
import { EntryIcon } from "../../lib/EntryIcon";
import { fmt, when, type MNode, type MNodeFull, type MVersion } from "../../lib/manuscript";
import { ENTRY_TYPES, type EntryType } from "../../lib/types";

export type PanelTab = "cena" | "versoes" | "revisao";
type Tab = PanelTab;

function docToParagraphs(doc: unknown): string[] {
  const out: string[] = [];
  const walk = (n: unknown) => {
    if (!n || typeof n !== "object") return;
    const x = n as { type?: string; text?: string; content?: unknown[] };
    if (x.type === "paragraph" || x.type === "heading") {
      const t = (x.content ?? []).map((c) => (c as { text?: string }).text ?? "").join("");
      out.push(t);
      return;
    }
    if (x.type === "horizontalRule") { out.push("* * *"); return; }
    (x.content ?? []).forEach(walk);
  };
  walk(doc);
  return out;
}

export function SidePanel({
  node, projectId, entries, nameIndex, cited, text, matcher, onSaved, onOpenEntry, onEntryCreated, onRestored, onClose,
  tab: tabProp, onTab, reviewSlot, reviewCount,
}: {
  node: MNodeFull; projectId: string; entries: NameEntry[]; nameIndex: Map<string, NameEntry>;
  cited: Map<string, number>; text: string; matcher: Matcher;
  onSaved: (n: MNode) => void; onOpenEntry: (id: string) => void; onEntryCreated: () => void;
  onRestored: (n: MNodeFull) => void; onClose?: () => void;
  tab?: Tab; onTab?: (t: Tab) => void; reviewSlot?: ReactNode; reviewCount?: number;
}) {
  const [tabState, setTabState] = useState<Tab>("cena");
  const tab = tabProp ?? tabState;
  const setTab = (t: Tab) => { setTabState(t); onTab?.(t); };
  const [summary, setSummary] = useState(node.summary ?? "");
  const [notes, setNotes] = useState(node.notes ?? "");
  const [storyTime, setStoryTime] = useState(node.storyTime ?? "");
  const [target, setTarget] = useState(node.wordTarget ? String(node.wordTarget) : "");
  const [versions, setVersions] = useState<MVersion[] | null>(null);
  const [label, setLabel] = useState("");
  const [preview, setPreview] = useState<{ v: MVersion; paras: string[] } | null>(null);
  const [newType, setNewType] = useState<Record<string, EntryType>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setSummary(node.summary ?? ""); setNotes(node.notes ?? ""); setStoryTime(node.storyTime ?? "");
    setTarget(node.wordTarget ? String(node.wordTarget) : ""); setVersions(null); setPreview(null);
  }, [node.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (tab !== "versoes" || versions) return;
    api.get<{ versions: MVersion[] }>(`/manuscript/nodes/${node.id}/versions`).then((r) => setVersions(r.versions)).catch(() => setVersions([]));
  }, [tab, versions, node.id]);

  async function patch(p: Record<string, unknown>) {
    try { const r = await api.patch<{ node: MNode }>(`/manuscript/nodes/${node.id}`, p); onSaved(r.node); } catch { /* mostra no editor */ }
  }

  const people = useMemo(() => entries.filter((e) => ["character", "creature", "deity"].includes(e.type)).sort((a, b) => a.title.localeCompare(b.title)), [entries]);
  const places = useMemo(() => entries.filter((e) => ["location", "region"].includes(e.type)).sort((a, b) => a.title.localeCompare(b.title)), [entries]);
  const citedList = useMemo(() => [...cited.entries()].map(([id, n]) => ({ e: nameIndex.get(id), n })).filter((x) => x.e).sort((a, b) => b.n - a.n), [cited, nameIndex]);
  const unknown = useMemo(() => unknownNames(text, matcher), [text, matcher]);

  async function createEntry(name: string) {
    setBusy(true);
    try {
      await api.post(`/projects/${projectId}/entries`, { type: newType[name] ?? "character", title: name });
      onEntryCreated();
    } finally { setBusy(false); }
  }

  async function snapshot() {
    setBusy(true);
    try {
      await api.post(`/manuscript/nodes/${node.id}/versions`, { label: label.trim() || undefined });
      setLabel(""); setVersions(null);
    } finally { setBusy(false); }
  }
  async function view(v: MVersion) {
    const r = await api.get<{ version: { body: unknown } }>(`/manuscript/versions/${v.id}`);
    setPreview({ v, paras: docToParagraphs(r.version.body) });
  }
  async function restore(v: MVersion) {
    if (!confirm(`Voltar o texto para a versão de ${when(v.createdAt)} (${fmt(v.wordCount)} palavras)? O texto atual fica guardado como versão "antes de restaurar".`)) return;
    setBusy(true);
    try {
      const r = await api.post<{ node: MNodeFull }>(`/manuscript/versions/${v.id}/restore`);
      setPreview(null); setVersions(null); onRestored(r.node);
    } finally { setBusy(false); }
  }

  const row = (e: NameEntry, extra?: React.ReactNode) => {
    const m = typeMeta(e.type);
    return (
      <button key={e.id} className="sp-entity" onClick={() => onOpenEntry(e.id)} title={e.summary ?? ""}>
        <span className="sp-avatar" style={{ background: m.tint, borderColor: m.color }}><EntryIcon type={e.type} size={14} color={m.color} /></span>
        <span className="sp-entity-text"><span className="sp-entity-name">{e.title}</span><span className="sp-entity-type" style={{ color: m.ink }}>{m.label}</span></span>
        {extra}
      </button>
    );
  };

  return (
    <div className="side-panel">
      <div className="sp-tabs">
        <button className={tab === "cena" ? "on" : ""} onClick={() => setTab("cena")}>Nesta cena</button>
        <button className={tab === "versoes" ? "on" : ""} onClick={() => setTab("versoes")}><IconHistory size={14} /> Versões</button>
        {reviewSlot && (
          <button className={tab === "revisao" ? "on" : ""} onClick={() => setTab("revisao")}>
            <IconChecklist size={14} /> Revisão{reviewCount ? <span className="sp-count">{reviewCount}</span> : null}
          </button>
        )}
        {onClose && <button className="sp-close" onClick={onClose} aria-label="fechar"><IconX size={16} /></button>}
      </div>

      {tab === "revisao" && reviewSlot && <div className="sp-body">{reviewSlot}</div>}

      {tab === "cena" && (
        <div className="sp-body">
          <section>
            <h4>Fichas citadas <span className="muted">({citedList.length})</span></h4>
            {citedList.length === 0 && <p className="sp-empty">Quando o texto citar um nome ou apelido de ficha, ele aparece aqui.</p>}
            {citedList.map(({ e, n }) => row(e!, <span className="sp-count">{n}×</span>))}
          </section>

          <section className="sp-grid">
            <label>Ponto de vista
              <select value={node.povEntryId ?? ""} onChange={(e) => void patch({ povEntryId: e.target.value || null })}>
                <option value="">—</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              </select>
            </label>
            <label>Onde
              <select value={node.locationEntryId ?? ""} onChange={(e) => void patch({ locationEntryId: e.target.value || null })}>
                <option value="">—</option>
                {places.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              </select>
            </label>
            <label>Quando (no mundo)
              <input value={storyTime} placeholder="ex.: Ano 1203, outono" onChange={(e) => setStoryTime(e.target.value)}
                onBlur={() => { if (storyTime !== (node.storyTime ?? "")) void patch({ storyTime: storyTime || null }); }} />
            </label>
            <label>Meta de palavras
              <input type="number" min={0} value={target} placeholder="—" onChange={(e) => setTarget(e.target.value)}
                onBlur={() => { const v = target ? Number(target) : null; if (v !== (node.wordTarget ?? null)) void patch({ wordTarget: v }); }} />
            </label>
          </section>

          <section>
            <h4>Resumo</h4>
            <textarea rows={3} value={summary} placeholder="O que acontece aqui, em 1–3 frases (os agentes usam isso como memória)."
              onChange={(e) => setSummary(e.target.value)} onBlur={() => { if (summary !== (node.summary ?? "")) void patch({ summary: summary || null }); }} />
          </section>

          {unknown.length > 0 && (
            <section>
              <h4>Nomes sem ficha</h4>
              <p className="sp-empty">Aparecem 2+ vezes com maiúscula e ainda não têm ficha.</p>
              {unknown.map((u) => (
                <div key={u.name} className="sp-unknown">
                  <span className="grow"><strong>{u.name}</strong> <span className="muted">{u.count}×</span></span>
                  <select value={newType[u.name] ?? "character"} onChange={(e) => setNewType((t) => ({ ...t, [u.name]: e.target.value as EntryType }))}>
                    {ENTRY_TYPES.filter((t) => t !== "chapter" && t !== "scene").map((t) => <option key={t} value={t}>{typeMeta(t).label}</option>)}
                  </select>
                  <button onClick={() => createEntry(u.name)} disabled={busy} title="criar ficha"><IconPlus size={14} /></button>
                </div>
              ))}
            </section>
          )}

          <section>
            <h4>Notas do autor</h4>
            <textarea rows={4} value={notes} placeholder="Lembretes, ideias, o que falta…" onChange={(e) => setNotes(e.target.value)}
              onBlur={() => { if (notes !== (node.notes ?? "")) void patch({ notes: notes || null }); }} />
          </section>
        </div>
      )}

      {tab === "versoes" && (
        <div className="sp-body">
          {versions?.some((v) => v.label === "Rascunho do Escritor" || v.label === "Versão do Editor-chefe") && <LearnBox nodeId={node.id} projectId={projectId} />}
          <section>
            <p className="sp-empty">O texto é fotografado sozinho a cada ~10 min de edição. Você também pode salvar um marco.</p>
            <div className="row" style={{ gap: 6 }}>
              <input value={label} placeholder="nome do marco (opcional)" onChange={(e) => setLabel(e.target.value)} />
              <button onClick={snapshot} disabled={busy} title="salvar versão agora"><IconDeviceFloppy size={16} /></button>
            </div>
          </section>
          <section>
            {versions === null && <p className="sp-empty">Carregando…</p>}
            {versions?.length === 0 && <p className="sp-empty">Nenhuma versão ainda.</p>}
            {versions?.map((v) => (
              <div key={v.id} className="sp-version">
                <div className="grow">
                  <div>{v.label || (v.auto ? "Automática" : "Marco")}</div>
                  <div className="muted" style={{ fontSize: 12 }}>{when(v.createdAt)} · {fmt(v.wordCount)} palavras</div>
                </div>
                <button onClick={() => view(v)} title="ver"><IconEye size={15} /></button>
                <button onClick={() => restore(v)} disabled={busy} title="restaurar"><IconRestore size={15} /></button>
              </div>
            ))}
          </section>
        </div>
      )}

      {preview && (
        <div className="modal-backdrop ms-preview-backdrop" onClick={() => setPreview(null)}>
          <div className="modal-sheet ms-preview" onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ marginBottom: 10 }}>
              <strong className="grow">{preview.v.label || "Versão"} · {when(preview.v.createdAt)}</strong>
              <button onClick={() => restore(preview.v)} disabled={busy}><IconRestore size={15} /> Restaurar esta</button>
              <button onClick={() => setPreview(null)}><IconX size={15} /></button>
            </div>
            <div className="ms-preview-text">{preview.paras.map((p, i) => <p key={i}>{p}</p>)}</div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Compara o texto que a IA escreveu com o que você mudou e propõe regras para os agentes não repetirem os erros. */
function LearnBox({ nodeId, projectId }: { nodeId: string; projectId: string }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  return (
    <section className="sp-learn">
      <p className="sp-empty">Este capítulo foi escrito pela IA. Depois de ajustar o texto do seu jeito, a IA compara com a versão dela e propõe regras para não repetir os mesmos erros.</p>
      <button disabled={busy} onClick={async () => {
        setBusy(true); setMsg(null); setOk(false);
        try {
          const r = await api.post<{ proposed: number; compared: number }>(`/manuscript/nodes/${nodeId}/learn`, {});
          setOk(r.proposed > 0);
          setMsg(r.proposed ? `${r.proposed} regra${r.proposed > 1 ? "s" : ""} proposta${r.proposed > 1 ? "s" : ""} a partir de ${r.compared} trechos que você mudou.` : `Comparei ${r.compared} trechos e não achei um padrão que valha virar regra.`);
        } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
      }}>{busy ? <IconLoader2 size={15} className="spin" /> : <IconSchool size={15} />} Aprender com minhas edições</button>
      {msg && <p className="sp-empty">{msg} {ok && <Link to={`/worlds/${projectId}/agentes`}>Ver e aprovar em Agentes → Regras aprendidas</Link>}</p>}
    </section>
  );
}
