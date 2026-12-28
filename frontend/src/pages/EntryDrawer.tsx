import { useEffect, useRef, useState } from "react";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { IconTrash } from "@tabler/icons-react";
import { api } from "../lib/api";
import { mentionExtension, type MItem } from "../lib/mention";
import { typeMeta } from "../lib/entryTypes";
import { EntryIcon } from "../lib/EntryIcon";
import { INTERVIEWABLE } from "../lib/templates";
import type { EntryType } from "../lib/types";
import { DetailsTab } from "./drawer/DetailsTab";
import { TagsTab } from "./drawer/TagsTab";
import { ReferencesTab } from "./drawer/ReferencesTab";
import { RelationsTab } from "./drawer/RelationsTab";
import { InterviewTab } from "./drawer/InterviewTab";
import { VoiceTab } from "./drawer/VoiceTab";
import { MECHANICS_SPEC, SENSES_SPEC, SpecTab } from "./drawer/SpecTab";
import { FocusMode } from "./FocusMode";

interface FullEntry {
  id: string; title: string; summary: string | null; type: string;
  body: unknown; status: string; metadata: Record<string, unknown>; aliases?: string[];
}

type Tab = "conteudo" | "detalhes" | "voz" | "sentidos" | "custo" | "tags" | "refs" | "relacoes" | "entrevista";

function tabsFor(type: string | undefined): { k: Tab; label: string }[] {
  const base: { k: Tab; label: string }[] = [
    { k: "conteudo", label: "Conteúdo" },
    { k: "detalhes", label: "Detalhes" },
    ...(type === "character" ? [{ k: "voz" as Tab, label: "Voz" }] : []),
    ...(type === "location" || type === "region" ? [{ k: "sentidos" as Tab, label: "Sentidos" }] : []),
    ...(type && ["magic_system", "item", "species", "creature", "deity", "religion", "lore"].includes(type) ? [{ k: "custo" as Tab, label: "Custo e limites" }] : []),
    { k: "tags", label: "Tags" },
    { k: "refs", label: "Referências" },
    { k: "relacoes", label: "Relações" },
  ];
  if (type && INTERVIEWABLE.has(type as EntryType)) base.push({ k: "entrevista", label: "Entrevista" });
  return base;
}

function Toolbar({ editor }: { editor: Editor | null }) {
  if (!editor) return null;
  const btn = (active: boolean, on: () => void, label: string) => (
    <button type="button" onMouseDown={(e) => { e.preventDefault(); on(); }}
      style={{ padding: "2px 8px", background: active ? "var(--accent)" : "var(--panel-2)", borderColor: "transparent" }}>{label}</button>
  );
  return (
    <div className="row" style={{ gap: 4, flexWrap: "wrap", marginBottom: 6 }}>
      {btn(editor.isActive("bold"), () => editor.chain().focus().toggleBold().run(), "B")}
      {btn(editor.isActive("italic"), () => editor.chain().focus().toggleItalic().run(), "i")}
      {btn(editor.isActive("heading", { level: 2 }), () => editor.chain().focus().toggleHeading({ level: 2 }).run(), "H2")}
      {btn(editor.isActive("bulletList"), () => editor.chain().focus().toggleBulletList().run(), "• lista")}
      {btn(editor.isActive("blockquote"), () => editor.chain().focus().toggleBlockquote().run(), "❝")}
    </div>
  );
}

export function EntryDrawer({ entryId, projectId, onClose }: { entryId: string; projectId: string; onClose: () => void }) {
  const [entry, setEntry] = useState<FullEntry | null>(null);
  const [tab, setTab] = useState<Tab>("conteudo");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [aliases, setAliases] = useState("");
  const [status, setStatus] = useState<string>("draft");
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [focus, setFocus] = useState(false);
  const entriesRef = useRef<MItem[]>([]);

  const linkMention = (mid: string) => {
    if (mid && mid !== entryId) void api.post(`/projects/${projectId}/relationships`, { sourceId: entryId, targetId: mid, type: "aparece_em" }).catch(() => {});
  };
  const editor = useEditor({ extensions: [StarterKit, mentionExtension(() => entriesRef.current, linkMention)], content: "" });

  useEffect(() => {
    api.get<{ entries: MItem[] }>(`/projects/${projectId}/entries`)
      .then((r) => { entriesRef.current = r.entries.filter((e) => e.id !== entryId); })
      .catch(() => {});
  }, [projectId, entryId]);

  async function reload() {
    const r = await api.get<{ entry: FullEntry }>(`/entries/${entryId}`);
    setEntry(r.entry); setTitle(r.entry.title); setSummary(r.entry.summary ?? ""); setStatus(r.entry.status);
    setAliases((r.entry.aliases ?? []).join(", "));
  }

  useEffect(() => {
    api.get<{ entry: FullEntry }>(`/entries/${entryId}`).then((r) => {
      setEntry(r.entry);
      setTitle(r.entry.title);
      setSummary(r.entry.summary ?? "");
      setStatus(r.entry.status);
      setAliases((r.entry.aliases ?? []).join(", "));
    });
  }, [entryId]);

  useEffect(() => {
    const body = entry?.body as { type?: string } | undefined;
    if (editor && body && body.type === "doc") editor.commands.setContent(body as object);
  }, [editor, entry]);

  async function saveContent() {
    if (!editor) return;
    setSaving(true);
    try {
      const aliasList = [...new Set(aliases.split(/[,;\n]/).map((a) => a.trim()).filter(Boolean))];
      await api.patch(`/entries/${entryId}`, { title, summary, status, aliases: aliasList, body: editor.getJSON() });
      setSavedAt(new Date().toLocaleTimeString());
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!confirm(`Excluir a ficha "${title}"? Isso remove o card do quadro, as relações e menções dela. Não dá pra desfazer.`)) return;
    await api.del(`/entries/${entryId}`);
    onClose();
  }

  return (
    <>
    <div className="drawer-panel" style={{ position: "absolute", top: 0, right: 0, bottom: 0, width: "min(440px, 100%)", zIndex: 20, background: "var(--panel)", borderLeft: "1px solid var(--border)", display: "flex", flexDirection: "column", boxShadow: "-8px 0 24px rgba(20,24,40,.12)" }}>
      <div className="row" style={{ padding: "10px 12px", borderBottom: "1px solid var(--border)" }}>
        {entry && <EntryIcon type={entry.type} size={22} color={typeMeta(entry.type).color} />}
        <span className="muted grow" style={{ fontSize: 12 }}>{entry ? typeMeta(entry.type).label : ""} · {title}</span>
        <button onClick={remove} title="excluir ficha" style={{ padding: "4px 7px", color: "var(--danger)" }}><IconTrash size={16} /></button>
        <button onClick={onClose}>fechar</button>
      </div>

      <div className="row" style={{ gap: 2, padding: "6px 8px", borderBottom: "1px solid var(--border)", flexWrap: "wrap" }}>
        {tabsFor(entry?.type).map((t) => (
          <button key={t.k} onClick={() => setTab(t.k)}
            style={{ padding: "4px 8px", fontSize: 13, background: tab === t.k ? "var(--panel-2)" : "transparent", color: tab === t.k ? "var(--text)" : "var(--muted)", border: "none" }}>
            {t.label}
          </button>
        ))}
      </div>

      <div style={{ padding: 12, overflow: "auto", flex: 1 }}>
        {tab === "conteudo" && (
          <div className="stack">
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Título" style={{ fontSize: 18, fontWeight: 700 }} />
            <input value={aliases} onChange={(e) => setAliases(e.target.value)} title="separe por vírgula — o Manuscrito reconhece esses nomes no texto"
              placeholder="Também chamado de… (apelidos, títulos, separados por vírgula)" style={{ fontSize: 13 }} />
            <textarea value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Resumo curto…" rows={2} />
            <div className="row">
              <span className="muted" style={{ fontSize: 13 }}>status:</span>
              <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 140 }}>
                <option value="draft">Rascunho</option>
                <option value="canon">Canônico</option>
                <option value="archived">Arquivado</option>
              </select>
              <span className="grow" />
              {savedAt && <span className="muted" style={{ fontSize: 12 }}>salvo {savedAt}</span>}
              <button className="primary" onClick={saveContent} disabled={saving}>{saving ? "…" : "Salvar"}</button>
            </div>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                <Toolbar editor={editor} />
                <button onClick={() => setFocus(true)} title="escrita sem distração (santuário)">Modo foco</button>
              </div>
              <div className="tiptap-wrap"><EditorContent editor={editor} /></div>
            </div>
          </div>
        )}
        {tab === "detalhes" && entry && <DetailsTab entryId={entryId} type={entry.type} initialMetadata={entry.metadata ?? {}} />}
        {tab === "voz" && <VoiceTab entryId={entryId} />}
        {tab === "sentidos" && <SpecTab entryId={entryId} spec={SENSES_SPEC} />}
        {tab === "custo" && <SpecTab entryId={entryId} spec={MECHANICS_SPEC} />}
        {tab === "tags" && <TagsTab entryId={entryId} projectId={projectId} />}
        {tab === "refs" && <ReferencesTab entryId={entryId} />}
        {tab === "relacoes" && <RelationsTab entryId={entryId} projectId={projectId} />}
        {tab === "entrevista" && <InterviewTab entryId={entryId} title={title || "personagem"} />}
      </div>
    </div>
    {focus && <FocusMode entryId={entryId} projectId={projectId} onClose={() => { setFocus(false); void reload(); }} />}
    </>
  );
}
