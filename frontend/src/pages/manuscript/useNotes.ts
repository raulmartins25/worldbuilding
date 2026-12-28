// Comentários do nó aberto (estilo Google Docs): cada um é uma conversa autor ↔ IA presa a um trecho.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import type { ReviewComment, Severity } from "../../lib/review";

export interface NoteProposal { titulo: string; explicacao: string; texto: string; applied?: boolean; }
export interface NoteMsg { id: string; noteId: string; role: "author" | "ai"; text: string; proposals: NoteProposal[]; createdAt: string; }
export interface MNote {
  id: string; nodeId: string; quote: string; note: string; position: number;
  status: "open" | "analyzed" | "resolved"; createdAt: string; messages: NoteMsg[];
}

export interface NotesState {
  notes: MNote[]; error: string | null; busy: Set<string>; analyzingAll: boolean;
  add: (quote: string, note: string, position?: number) => Promise<MNote | null>;
  reply: (id: string, text: string) => Promise<boolean>;
  askAi: (id: string) => Promise<boolean>;
  apply: (id: string, messageId: string, index: number, quote: string) => Promise<void>;
  resolve: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  analyzeAll: () => Promise<void>;
  reload: () => Promise<void>;
  clearError: () => void;
  fail: (message: string) => void;
}

export const NOTE_PREFIX = "note:";
/** Os comentários viram marcas no texto, como os da revisão (id com prefixo para diferenciar no clique). */
export function noteMarks(notes: MNote[]): ReviewComment[] {
  return notes.filter((n) => n.status !== "resolved").map((n) => ({
    id: `${NOTE_PREFIX}${n.id}`, runId: "", agent: "author_note", severity: "nota" as unknown as Severity, category: null,
    quote: n.quote, message: n.note, suggestion: null, anchored: true, position: n.position, status: "open" as const,
  }));
}
/** Comentário que ainda espera a IA: o último a falar foi o autor. */
export const awaitingAi = (n: MNote) => n.messages.length > 0 && n.messages[n.messages.length - 1].role === "author";

export function useNotes(nodeId: string | null): NotesState {
  const [notes, setNotes] = useState<MNote[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [analyzingAll, setAnalyzingAll] = useState(false);
  const cur = useRef(nodeId);
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const put = (n: MNote) => setNotes((l) => (l.some((x) => x.id === n.id) ? l.map((x) => (x.id === n.id ? n : x)) : [...l, n])
    .filter((x) => x.status !== "resolved").sort((a, b) => a.position - b.position));
  const mark = (id: string, on: boolean) => setBusy((s) => { const t = new Set(s); if (on) t.add(id); else t.delete(id); return t; });

  const reload = useCallback(async () => {
    const id = cur.current;
    if (!id) return;
    try {
      const r = await api.get<{ notes: MNote[] }>(`/manuscript/nodes/${id}/notes`);
      if (cur.current === id) setNotes(r.notes);
    } catch (e) { if (cur.current === id) setError(msg(e)); }
  }, []);

  useEffect(() => { cur.current = nodeId; setNotes([]); setError(null); setBusy(new Set()); if (nodeId) void reload(); }, [nodeId, reload]);

  const add = useCallback(async (quote: string, note: string, position?: number) => {
    const id = cur.current;
    if (!id) return null;
    setError(null);
    try { const r = await api.post<{ note: MNote }>(`/manuscript/nodes/${id}/notes`, { quote, note, position }); put(r.note); return r.note; }
    catch (e) { setError(msg(e)); return null; }
  }, []);

  const reply = useCallback(async (nid: string, text: string) => {
    setError(null);
    try { const r = await api.post<{ note: MNote }>(`/notes/${nid}/messages`, { text }); put(r.note); return true; }
    catch (e) { setError(msg(e)); return false; }
  }, []);

  const askAi = useCallback(async (nid: string) => {
    setError(null); mark(nid, true);
    try { const r = await api.post<{ note: MNote }>(`/notes/${nid}/ai`, {}); put(r.note); return true; }
    catch (e) { setError(msg(e)); return false; } finally { mark(nid, false); }
  }, []);

  const apply = useCallback(async (nid: string, messageId: string, index: number, quote: string) => {
    try { const r = await api.post<{ note: MNote }>(`/notes/${nid}/apply`, { messageId, index, quote }); put(r.note); }
    catch (e) { setError(msg(e)); }
  }, []);

  const resolve = useCallback(async (nid: string) => {
    setNotes((l) => l.filter((n) => n.id !== nid));
    try { await api.patch(`/notes/${nid}`, { status: "resolved" }); } catch (e) { setError(msg(e)); void reload(); }
  }, [reload]);

  const remove = useCallback(async (nid: string) => {
    setNotes((l) => l.filter((n) => n.id !== nid));
    try { await api.del(`/notes/${nid}`); } catch (e) { setError(msg(e)); void reload(); }
  }, [reload]);

  const analyzeAll = useCallback(async () => {
    const id = cur.current;
    if (!id) return;
    setError(null); setAnalyzingAll(true);
    try { const r = await api.post<{ notes: MNote[] }>(`/manuscript/nodes/${id}/notes/analyze`, {}); if (cur.current === id) setNotes(r.notes); }
    catch (e) { setError(msg(e)); } finally { setAnalyzingAll(false); }
  }, []);

  return { notes, error, busy, analyzingAll, add, reply, askAi, apply, resolve, remove, analyzeAll, reload, clearError: () => setError(null), fail: (m: string) => setError(m) };
}
