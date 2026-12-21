// Estado da Sala de Revisão do nó aberto: última rodada, comentários e acompanhamento enquanto roda.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import type { CommentStatus, ReviewComment, ReviewRun } from "../../lib/review";

export interface ReviewState {
  run: ReviewRun | null; comments: ReviewComment[]; loaded: boolean; error: string | null;
  start: (agents: string[]) => Promise<boolean>;
  setStatus: (id: string, status: CommentStatus) => Promise<void>;
  reload: () => Promise<void>;
}

export function useReview(nodeId: string | null): ReviewState {
  const [run, setRun] = useState<ReviewRun | null>(null);
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cur = useRef(nodeId);

  const reload = useCallback(async () => {
    const id = cur.current;
    if (!id) return;
    try {
      const r = await api.get<{ run: ReviewRun | null; comments: ReviewComment[] }>(`/manuscript/nodes/${id}/review`);
      if (cur.current !== id) return;
      setRun(r.run); setComments(r.comments); setLoaded(true);
    } catch (e) { if (cur.current === id) setError(e instanceof Error ? e.message : String(e)); }
  }, []);

  useEffect(() => {
    cur.current = nodeId; setRun(null); setComments([]); setLoaded(false); setError(null);
    if (nodeId) void reload();
  }, [nodeId, reload]);

  // enquanto roda, consulta a cada 2,5 s (os comentários de cada agente vão chegando)
  const running = run?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => void reload(), 2500);
    return () => window.clearInterval(t);
  }, [running, reload]);

  const start = useCallback(async (agents: string[]) => {
    const id = cur.current;
    if (!id) return false;
    setError(null);
    try {
      const r = await api.post<{ run: ReviewRun; comments: ReviewComment[] }>(`/manuscript/nodes/${id}/review`, { agents });
      if (cur.current === id) { setRun(r.run); setComments([]); }
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; }
  }, []);

  const setStatus = useCallback(async (cid: string, status: CommentStatus) => {
    setComments((l) => l.map((c) => (c.id === cid ? { ...c, status } : c)));
    try { await api.patch(`/review/comments/${cid}`, { status }); } catch { void reload(); }
  }, [reload]);

  return { run, comments, loaded, error, start, setStatus, reload };
}
