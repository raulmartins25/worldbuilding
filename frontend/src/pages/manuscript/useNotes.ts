// Notas do autor para a IA no nó aberto: marcar trecho + nota, editar, apagar e pedir "Analisar com IA".
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import type { ReviewComment, Severity } from "../../lib/review";

export interface MNote { id: string; nodeId: string; quote: string; note: string; position: number; status: "open" | "analyzed" | "resolved"; createdAt: string; }

export interface NotesState {
  notes: MNote[]; error: string | null; analyzing: boolean;
  add: (quote: string, note: string) => Promise<MNote | null>;
  update: (id: string, patch: { note?: string; status?: MNote["status"] }) => Promise<void>;
  remove: (id: string) => Promise<void>;
  analyze: (ids?: string[]) => Promise<boolean>;
  reload: () => Promise<void>;
}

export const NOTE_PREFIX = "note:";
/** As notas viram marcas no texto, como os comentários da revisão (id com prefixo para diferenciar no clique). */
export function noteMarks(notes: MNote[]): ReviewComment[] {
  return notes.filter((n) => n.status !== "resolved").map((n) => ({
    id: `${NOTE_PREFIX}${n.id}`, runId: "", agent: "author_note", severity: "nota" as unknown as Severity, category: null,
    quote: n.quote, message: n.note, suggestion: null, anchored: true, position: n.position, status: "open" as const,
  }));
}

export function useNotes(nodeId: string | null, onAnalyzing: () => void): NotesState {
  const [notes, setNotes] = useState<MNote[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const cur = useRef(nodeId);
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

  const reload = useCallback(async () => {
    const id = cur.current;
    if (!id) return;
    try {
      const r = await api.get<{ notes: MNote[] }>(`/manuscript/nodes/${id}/notes`);
      if (cur.current === id) setNotes(r.notes);
    } catch (e) { if (cur.current === id) setError(msg(e)); }
  }, []);

  useEffect(() => { cur.current = nodeId; setNotes([]); setError(null); if (nodeId) void reload(); }, [nodeId, reload]);

  const add = useCallback(async (quote: string, note: string) => {
    const id = cur.current;
    if (!id) return null;
    setError(null);
    try {
      const r = await api.post<{ note: MNote }>(`/manuscript/nodes/${id}/notes`, { quote, note });
      setNotes((l) => [...l, r.note].sort((a, b) => a.position - b.position));
      return r.note;
    } catch (e) { setError(msg(e)); return null; }
  }, []);

  const update = useCallback(async (nid: string, patch: { note?: string; status?: MNote["status"] }) => {
    setNotes((l) => l.map((n) => (n.id === nid ? { ...n, ...patch } : n)).filter((n) => n.status !== "resolved"));
    try { await api.patch(`/notes/${nid}`, patch); } catch (e) { setError(msg(e)); void reload(); }
  }, [reload]);

  const remove = useCallback(async (nid: string) => {
    setNotes((l) => l.filter((n) => n.id !== nid));
    try { await api.del(`/notes/${nid}`); } catch (e) { setError(msg(e)); void reload(); }
  }, [reload]);

  const analyze = useCallback(async (ids?: string[]) => {
    const id = cur.current;
    if (!id) return false;
    setError(null); setAnalyzing(true);
    try {
      await api.post(`/manuscript/nodes/${id}/notes/analyze`, ids?.length ? { ids } : {});
      onAnalyzing();
      return true;
    } catch (e) { setError(msg(e)); return false; } finally { setAnalyzing(false); }
  }, [onAnalyzing]);

  return { notes, error, analyzing, add, update, remove, analyze, reload };
}
