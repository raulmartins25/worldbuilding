// Próximo capítulo: briefing → plano (editável) → escrita, revisão e edição → aprovação → Arquivista.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  IconArrowLeft, IconSparkles, IconLoader2, IconCheck, IconAlertTriangle, IconPlus, IconTrash, IconArrowUp, IconArrowDown,
  IconRefresh, IconPencil, IconBook2, IconArchive, IconCircle, IconPlayerSkipForward, IconChevronDown, IconChevronRight,
} from "@tabler/icons-react";
import { api, ApiError } from "../../lib/api";
import { fmt, countWords, type Book, type MNode } from "../../lib/manuscript";
import { AGENT_META } from "../../lib/review";

// ── tipos ──
interface Decisao { anotacoes: number[]; pergunta: string; por_que: string; opcoes: string[]; onde: string; }
interface Scene { titulo: string; pov?: string; onde?: string; objetivo?: string; conflito?: string; virada?: string; batidas?: string[]; personagens?: string[]; palavras?: number; }
interface Plan { titulo: string; logline: string; cenas: Scene[]; fios?: string[]; gancho?: string; }
interface Step { key: string; label: string; status: "pending" | "running" | "done" | "failed" | "skipped"; model?: string; costUsd?: number; count?: number; done?: number; total?: number; error?: string; group?: string; }
interface ReviewItem { agent: string; agentLabel: string; severity: string; quote: string | null; message: string; suggestion: string | null; }
interface Proposal {
  resumo: string;
  novas_fichas: { tipo: string; titulo: string; resumo?: string; apelidos?: string[]; existe?: boolean }[];
  atualizacoes: { ficha: string; nota: string; encontrada?: boolean }[];
  eventos: { titulo: string; quando?: string; descricao?: string; participantes?: string[] }[];
  estados?: { personagem: string; onde?: string; fisico?: string; emocional?: string; poder?: string; itens?: string; sabe?: string }[];
  revelacoes?: { segredo: string; quem: string }[];
  promessas?: { titulo: string; acao: "plantada" | "paga" }[];
  capitulo?: number;
}
interface Job {
  id: string; bookId: string; afterNodeId: string | null; status: "planning" | "plan_ready" | "writing" | "ready" | "approved" | "discarded" | "failed";
  step: string | null; brief: { title?: string; goal: string; words: number; povEntryId?: string | null; povTitle?: string | null; notes?: string; reviewers: string[];
    emAberto?: string[]; rewriteCheck?: { status: "running" | "done" | "failed"; decisoes?: Decisao[]; error?: string } | null };
  plan: Plan | null; draft: string | null; final: string | null; editorNotes: string | null; review: ReviewItem[]; progress: Step[];
  archive: { status: "running" | "ready" | "failed" | "applied"; proposal?: Proposal; error?: string; applied?: Record<string, number>; costUsd?: number } | null;
  nodeId: string | null; costUsd: number; error: string | null; createdAt: string;
}
interface JobLite { id: string; status: Job["status"]; title: string | null; goal: string; costUsd: number; createdAt: string; }
interface Estimate { parts: { key: string; label: string; model: string; modelLabel: string; usd: number | null }[]; planUsd: number; writeUsd: number; totalUsd: number; missingSummaries: number; }
interface IdxEntry { id: string; title: string; type: string; }

const usd = (v: number | null | undefined) => (v == null ? "?" : `US$ ${v > 0 && v < 0.01 ? v.toFixed(3).replace(".", ",") : v.toFixed(2).replace(".", ",")}`);
const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error)?.message ?? String(e));
const REVIEWERS = ["continuity", "world_rules", "dialogue", "prose", "structure", "repetition", "grammar"];
const DEFAULT_REVIEWERS = ["continuity", "world_rules", "dialogue", "prose", "repetition", "critic"];
const STATUS_PT: Record<Job["status"], string> = {
  planning: "planejando", plan_ready: "plano pronto", writing: "escrevendo", ready: "pronto para aprovar",
  approved: "aprovado", discarded: "descartado", failed: "parou com erro",
};

/** Ordem de leitura do livro (partes, capítulos, cenas). */
function ordered(nodes: MNode[], bookId: string) {
  const inBook = nodes.filter((n) => n.bookId === bookId);
  const out: { n: MNode; depth: number }[] = [];
  const walk = (pid: string | null, d: number) => {
    for (const n of inBook.filter((x) => x.parentId === pid).sort((a, b) => a.position - b.position)) { out.push({ n, depth: d }); walk(n.id, d + 1); }
  };
  walk(null, 0);
  return out;
}

/** Texto do capítulo com *itálico* e separadores de cena. */
function Prose({ text }: { text: string }) {
  const blocks = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  return (
    <div className="nc-prose">
      {blocks.map((b, i) => /^(\*\s*){3,}$/.test(b)
        ? <div key={i} className="nc-sep">* * *</div>
        : <p key={i}>{b.split(/(\*[^*]+\*)/g).map((s, k) => (/^\*[^*]+\*$/.test(s) ? <em key={k}>{s.slice(1, -1)}</em> : s))}</p>)}
    </div>
  );
}

function StepList({ steps }: { steps: Step[] }) {
  return (
    <div className="nc-steps">
      {steps.map((s) => {
        const meta = s.key.startsWith("r:") ? AGENT_META[s.key.slice(2)] : null;
        return (
          <div key={s.key} className={`nc-step st-${s.status}`}>
            <span className="nc-step-ico">
              {s.status === "running" ? <IconLoader2 size={15} className="spin" /> : s.status === "done" ? <IconCheck size={15} />
                : s.status === "failed" ? <IconAlertTriangle size={15} /> : s.status === "skipped" ? <IconPlayerSkipForward size={14} /> : <IconCircle size={12} />}
            </span>
            {meta && <span className="rv-dot" style={{ background: meta.color }} />}
            <span className="grow">
              {s.label}
              {s.total ? <span className="muted"> · {s.done ?? 0}/{s.total} cenas</span> : null}
              {s.count != null && s.key.startsWith("r:") ? <span className="muted"> · {s.count} observações</span> : null}
              {s.count != null && s.key === "summarizer" ? <span className="muted"> · {s.count} resumos</span> : null}
              {s.status === "skipped" && <span className="muted"> · pulado</span>}
              {s.error && <span className="nc-step-err"> — {s.error}</span>}
            </span>
            {s.model && <span className="muted nc-step-model">{s.model.split("/")[1]}</span>}
            {s.costUsd != null && s.costUsd > 0 && <span className="muted nc-step-cost">{usd(s.costUsd)}</span>}
          </div>
        );
      })}
    </div>
  );
}

const STAGES = ["Briefing", "Plano", "Escrita e revisão", "Aprovação", "Arquivista"];
function stageOf(job: Job | null) {
  if (!job) return 0;
  return { planning: 1, plan_ready: 1, writing: 2, ready: 3, approved: 4, discarded: 0, failed: job.plan ? 2 : 1 }[job.status];
}

export function NextChapterView({ projectId }: { projectId: string }) {
  const { jobId } = useParams();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const [books, setBooks] = useState<Book[]>([]);
  const [nodes, setNodes] = useState<MNode[]>([]);
  const [chars, setChars] = useState<IdxEntry[]>([]);
  const [job, setJob] = useState<Job | null>(null);
  const [jobs, setJobs] = useState<JobLite[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showHist, setShowHist] = useState(false);
  const base = `/worlds/${projectId}/manuscrito`;

  useEffect(() => {
    api.get<{ books: Book[]; nodes: MNode[] }>(`/projects/${projectId}/manuscript`).then((r) => { setBooks(r.books); setNodes(r.nodes); }).catch((e) => setErr(errMsg(e)));
    api.get<{ entries: IdxEntry[] }>(`/projects/${projectId}/entries/index`).then((r) => setChars(r.entries.filter((e) => e.type === "character").sort((a, b) => a.title.localeCompare(b.title)))).catch(() => {});
    api.get<{ jobs: JobLite[] }>(`/projects/${projectId}/chapter-jobs`).then((r) => setJobs(r.jobs)).catch(() => {});
  }, [projectId]);

  const load = useCallback(async () => {
    if (!jobId) { setJob(null); return; }
    try { const r = await api.get<{ job: Job }>(`/chapter-jobs/${jobId}`); setJob(r.job); } catch (e) { setErr(errMsg(e)); }
  }, [jobId]);
  useEffect(() => { setJob(null); setErr(null); void load(); }, [load]);

  const live = job && (job.status === "planning" || job.status === "writing" || job.archive?.status === "running" || job.brief.rewriteCheck?.status === "running");
  useEffect(() => {
    if (!live) return;
    const t = window.setInterval(() => void load(), 2500);
    return () => window.clearInterval(t);
  }, [live, load]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await fn(); await load(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }

  const stage = stageOf(job);
  return (
    <div className="nc-page">
      <div className="nc-top">
        <Link to={job?.nodeId ? `${base}/${job.nodeId}` : base} className="nc-back"><IconArrowLeft size={16} /> Manuscrito</Link>
        <h1><IconSparkles size={20} /> Próximo capítulo</h1>
        <span className="grow" />
        {jobs.length > 0 && (
          <div className="nc-hist-wrap">
            <button className="nc-hist-btn" onClick={() => setShowHist((v) => !v)}>Trabalhos anteriores <IconChevronDown size={14} /></button>
            {showHist && (
              <div className="nc-hist">
                <button onClick={() => { setShowHist(false); navigate(`${base}/novo-capitulo`); }}><IconPlus size={14} /> Novo capítulo</button>
                {jobs.map((j) => (
                  <button key={j.id} onClick={() => { setShowHist(false); navigate(`${base}/novo-capitulo/${j.id}`); }} className={j.id === jobId ? "on" : ""}>
                    <b>{j.title || j.goal.slice(0, 50)}</b>
                    <span className="muted">{STATUS_PT[j.status]} · {new Date(j.createdAt).toLocaleDateString("pt-BR")} · {usd(j.costUsd)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="nc-stages">
        {STAGES.map((s, i) => <span key={s} className={i === stage ? "on" : i < stage ? "past" : ""}>{i + 1}. {s}</span>)}
      </div>

      {err && <div className="nc-err"><IconAlertTriangle size={16} /> {err}</div>}

      {!jobId && books.length > 0 && (
        <BriefForm projectId={projectId} books={books} nodes={nodes} chars={chars} initialAfter={search.get("depois")}
          onCreated={(id) => navigate(`${base}/novo-capitulo/${id}`)} onError={setErr} />
      )}
      {jobId && !job && !err && <p className="muted"><IconLoader2 size={16} className="spin" /> Carregando…</p>}

      {job && (
        <>
          <div className="nc-brief-line muted">
            <b>Pedido:</b> {job.brief.goal} · ~{fmt(job.brief.words)} palavras{job.brief.povTitle ? ` · ponto de vista: ${job.brief.povTitle}` : ""} · gasto até agora {usd(job.costUsd)}
          </div>

          {(job.status === "planning" || job.status === "writing") && (
            <div className="nc-card">
              <div className="nc-live"><IconLoader2 size={18} className="spin" /> {job.step ?? "Trabalhando…"}</div>
              <StepList steps={job.progress} />
              <p className="muted nc-small">Pode sair desta tela: o trabalho continua no servidor e você volta pelo botão "Próximo capítulo".</p>
              {job.status === "writing" && job.draft && <Collapsible title={`Rascunho até agora (${fmt(countWords(job.draft))} palavras)`}><Prose text={job.draft} /></Collapsible>}
            </div>
          )}

          {job.status === "failed" && (
            <div className="nc-card nc-failed">
              <div><IconAlertTriangle size={18} /> <b>Parou com erro:</b> {job.error}</div>
              <StepList steps={job.progress} />
              <div className="nc-actions">
                {job.plan && <button className="primary" disabled={busy} onClick={() => act(() => api.post(`/chapter-jobs/${job.id}/write`, {}))}><IconRefresh size={15} /> Tentar escrever de novo</button>}
                <button disabled={busy} onClick={() => act(() => api.post(`/chapter-jobs/${job.id}/replan`, {}))}><IconRefresh size={15} /> {job.plan ? "Pedir outro plano" : "Tentar planejar de novo"}</button>
                <button disabled={busy} onClick={() => act(() => api.post(`/chapter-jobs/${job.id}/discard`, {}).then(() => navigate(`${base}/novo-capitulo`)))}><IconTrash size={15} /> Descartar</button>
              </div>
            </div>
          )}

          {job.status === "plan_ready" && job.plan && (
            <PlanEditor projectId={projectId} job={job} busy={busy} onAct={act} onDiscard={() => act(() => api.post(`/chapter-jobs/${job.id}/discard`, {}).then(() => navigate(`${base}/novo-capitulo`)))} />
          )}

          {job.status === "ready" && (
            <ReadyView job={job} busy={busy} onAct={act}
              onApproved={(nodeId) => { void load(); navigate(`${base}/novo-capitulo/${job.id}`, { replace: true }); void nodeId; }}
              onDiscard={() => act(() => api.post(`/chapter-jobs/${job.id}/discard`, {}).then(() => navigate(`${base}/novo-capitulo`)))} />
          )}

          {job.status === "approved" && <ApprovedView job={job} base={base} busy={busy} onAct={act} />}
          {job.status === "discarded" && <div className="nc-card muted">Este trabalho foi descartado. <Link to={`${base}/novo-capitulo`}>Começar outro capítulo</Link></div>}
        </>
      )}
    </div>
  );
}

function Collapsible({ title, children, open: o = false }: { title: string; children: React.ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(o);
  return (
    <div className="nc-coll">
      <button className="nc-coll-head" onClick={() => setOpen((v) => !v)}>{open ? <IconChevronDown size={15} /> : <IconChevronRight size={15} />} {title}</button>
      {open && <div className="nc-coll-body">{children}</div>}
    </div>
  );
}

// ───────────────────────── 1. briefing ─────────────────────────

function BriefForm({ projectId, books, nodes, chars, initialAfter, onCreated, onError }: {
  projectId: string; books: Book[]; nodes: MNode[]; chars: IdxEntry[]; initialAfter: string | null;
  onCreated: (id: string) => void; onError: (m: string | null) => void;
}) {
  const startNode = initialAfter ? nodes.find((n) => n.id === initialAfter) : undefined;
  const [bookId, setBookId] = useState(startNode?.bookId ?? books[0].id);
  const order = useMemo(() => ordered(nodes, bookId), [nodes, bookId]);
  const choices = order.filter((o) => o.n.kind !== "scene");
  const defaultAfter = () => {
    if (startNode && startNode.bookId === bookId) return startNode.kind === "scene" ? startNode.parentId ?? "" : startNode.id;
    const chapters = choices.filter((o) => o.n.kind === "chapter");
    return chapters.length ? chapters[chapters.length - 1].n.id : "";
  };
  const [after, setAfter] = useState<string>(defaultAfter);
  useEffect(() => { setAfter(defaultAfter()); }, [bookId]); // eslint-disable-line react-hooks/exhaustive-deps
  const avg = useMemo(() => {
    const c = order.filter((o) => o.n.kind === "chapter" && o.n.wordCount > 300).map((o) => o.n.wordCount);
    return c.length ? Math.round(c.reduce((a, b) => a + b, 0) / c.length / 100) * 100 : 2500;
  }, [order]);
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [pov, setPov] = useState("");
  const [words, setWords] = useState<number>(avg);
  useEffect(() => setWords(avg), [avg]);
  const [notes, setNotes] = useState("");
  const [reviewers, setReviewers] = useState<string[]>(DEFAULT_REVIEWERS);
  const [est, setEst] = useState<Estimate | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => {
      const q = new URLSearchParams({ bookId, words: String(words || 2500), reviewers: reviewers.join(",") });
      if (after) q.set("afterNodeId", after);
      api.get<Estimate>(`/projects/${projectId}/chapter-jobs/estimate?${q}`).then(setEst).catch(() => setEst(null));
    }, 400);
    return () => window.clearTimeout(t);
  }, [projectId, bookId, after, words, reviewers]);

  async function submit() {
    if (goal.trim().length < 10) { onError("Conte em pelo menos uma frase o que precisa acontecer no capítulo."); return; }
    setSending(true); onError(null);
    try {
      const r = await api.post<{ job: { id: string } }>(`/projects/${projectId}/chapter-jobs`, {
        bookId, afterNodeId: after || null, title: title.trim() || undefined, goal: goal.trim(), words: Math.max(300, Math.min(12000, words || 2500)),
        povEntryId: pov || null, notes: notes.trim() || undefined, reviewers,
      });
      onCreated(r.job.id);
    } catch (e) { onError(errMsg(e)); } finally { setSending(false); }
  }

  return (
    <>
    <FromOutline projectId={projectId} onCreated={onCreated} onError={onError} />
    <div className="nc-card nc-form">
      <p className="muted nc-intro">Diga o que precisa acontecer. O Planejador monta as cenas usando o que já aconteceu e as fichas do mundo; você revisa o plano antes de qualquer texto ser escrito.</p>
      <div className="nc-row">
        {books.length > 1 && (
          <label>Livro<select value={bookId} onChange={(e) => setBookId(e.target.value)}>{books.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}</select></label>
        )}
        <label className="grow">Entra depois de
          <select value={after} onChange={(e) => setAfter(e.target.value)}>
            <option value="">— no fim do livro —</option>
            {choices.map((o) => <option key={o.n.id} value={o.n.id}>{"  ".repeat(o.depth)}{o.n.kind === "part" ? "▸ " : ""}{o.n.title}</option>)}
          </select>
        </label>
      </div>
      <label>O que precisa acontecer <span className="muted">(obrigatório)</span>
        <textarea rows={6} value={goal} onChange={(e) => setGoal(e.target.value)} maxLength={4000}
          placeholder="Ex.: os dois voltam ao bairro e descobrem quem entregou o nome deles. O capítulo termina com alguém batendo à porta." />
      </label>
      <div className="nc-row">
        <label className="grow">Título <span className="muted">(opcional)</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="O Planejador sugere se ficar vazio" /></label>
        <label>Ponto de vista
          <select value={pov} onChange={(e) => setPov(e.target.value)}>
            <option value="">— o Planejador decide —</option>
            {chars.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
        </label>
        <label className="nc-words">Tamanho<input type="number" min={300} max={12000} step={100} value={words} onChange={(e) => setWords(Number(e.target.value))} /><span className="muted nc-small">palavras</span></label>
      </div>
      <label>Notas <span className="muted">(tom, ritmo, o que evitar — opcional)</span>
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={4000} placeholder="Ex.: mais tenso que o capítulo anterior; nada de flashback." />
      </label>
      <div>
        <div className="nc-label">Revisores que leem o rascunho antes do Editor-chefe</div>
        <div className="nc-chips">
          {REVIEWERS.map((k) => {
            const on = reviewers.includes(k);
            return (
              <button key={k} className={`nc-chip${on ? " on" : ""}`} onClick={() => setReviewers((r) => (on ? r.filter((x) => x !== k) : [...r, k]))}>
                <span className="rv-dot" style={{ background: AGENT_META[k]?.color }} /> {AGENT_META[k]?.label ?? k}
              </button>
            );
          })}
        </div>
      </div>
      {est && (
        <div className="nc-est">
          {est.parts.map((p) => (
            <div key={p.key} className="nc-est-row"><span className="grow">{p.label}{p.modelLabel ? <span className="muted"> · {p.modelLabel}</span> : null}</span><span>~{usd(p.usd)}</span></div>
          ))}
          <div className="nc-est-row total"><span className="grow">Total estimado</span><span>~{usd(est.totalUsd)}</span></div>
          <div className="muted nc-small">Agora só roda o planejamento (~{usd(est.planUsd)}). A escrita (~{usd(est.writeUsd)}) só começa quando você aprovar o plano.</div>
        </div>
      )}
      <div className="nc-actions">
        <button className="primary" disabled={sending || goal.trim().length < 10} onClick={() => void submit()}>
          {sending ? <IconLoader2 size={15} className="spin" /> : <IconSparkles size={15} />} Planejar capítulo
        </button>
      </div>
    </div>
    </>
  );
}

// ───────────────────────── 2. plano ─────────────────────────

function PlanEditor({ projectId, job, busy, onAct, onDiscard }: {
  projectId: string; job: Job; busy: boolean; onAct: (fn: () => Promise<unknown>) => Promise<void>; onDiscard: () => void;
}) {
  const [plan, setPlan] = useState<Plan>(job.plan!);
  const [dirty, setDirty] = useState(false);
  const [ask, setAsk] = useState("");
  const [est, setEst] = useState<Estimate | null>(null);
  const planKey = useRef(JSON.stringify(job.plan));
  useEffect(() => {
    const k = JSON.stringify(job.plan);
    if (k !== planKey.current) { planKey.current = k; setPlan(job.plan!); setDirty(false); }
  }, [job.plan]);
  useEffect(() => {
    const words = plan.cenas.reduce((s, c) => s + (c.palavras || 0), 0) || job.brief.words;
    const q = new URLSearchParams({ bookId: job.bookId, words: String(Math.max(300, Math.min(12000, words))), reviewers: job.brief.reviewers.join(",") });
    if (job.afterNodeId) q.set("afterNodeId", job.afterNodeId);
    const t = window.setTimeout(() => api.get<Estimate>(`/projects/${projectId}/chapter-jobs/estimate?${q}`).then(setEst).catch(() => {}), 400);
    return () => window.clearTimeout(t);
  }, [projectId, job, plan.cenas]);

  const upd = (p: Partial<Plan>) => { setPlan((x) => ({ ...x, ...p })); setDirty(true); };
  const updScene = (i: number, s: Partial<Scene>) => upd({ cenas: plan.cenas.map((c, k) => (k === i ? { ...c, ...s } : c)) });
  const move = (i: number, d: -1 | 1) => { const c = [...plan.cenas]; const j = i + d; if (j < 0 || j >= c.length) return; [c[i], c[j]] = [c[j], c[i]]; upd({ cenas: c }); };
  const total = plan.cenas.reduce((s, c) => s + (c.palavras || 0), 0);
  const save = () => api.put(`/chapter-jobs/${job.id}/plan`, { plan });

  return (
    <div className="nc-card nc-plan">
      <div className="nc-plan-head">
        <label className="grow">Título<input value={plan.titulo} onChange={(e) => upd({ titulo: e.target.value })} /></label>
        <span className="muted nc-small">{plan.cenas.length} cenas · ~{fmt(total)} palavras</span>
      </div>
      <label>Em uma frase<textarea rows={2} value={plan.logline} onChange={(e) => upd({ logline: e.target.value })} /></label>

      {plan.cenas.map((c, i) => (
        <div key={i} className="nc-scene">
          <div className="nc-scene-head">
            <span className="nc-scene-n">{i + 1}</span>
            <input className="grow nc-scene-title" value={c.titulo} onChange={(e) => updScene(i, { titulo: e.target.value })} />
            <input className="nc-scene-words" type="number" min={150} max={6000} step={50} value={c.palavras ?? 0} onChange={(e) => updScene(i, { palavras: Number(e.target.value) })} title="palavras" />
            <button className="nc-icon" onClick={() => move(i, -1)} disabled={i === 0} title="Subir"><IconArrowUp size={15} /></button>
            <button className="nc-icon" onClick={() => move(i, 1)} disabled={i === plan.cenas.length - 1} title="Descer"><IconArrowDown size={15} /></button>
            <button className="nc-icon" onClick={() => upd({ cenas: plan.cenas.filter((_, k) => k !== i) })} disabled={plan.cenas.length <= 1} title="Remover cena"><IconTrash size={15} /></button>
          </div>
          <div className="nc-scene-meta">
            <label>Ponto de vista<input value={c.pov ?? ""} onChange={(e) => updScene(i, { pov: e.target.value })} /></label>
            <label>Onde<input value={c.onde ?? ""} onChange={(e) => updScene(i, { onde: e.target.value })} /></label>
          </div>
          <div className="nc-scene-grid">
            <label>Objetivo<textarea rows={2} value={c.objetivo ?? ""} onChange={(e) => updScene(i, { objetivo: e.target.value })} /></label>
            <label>Conflito<textarea rows={2} value={c.conflito ?? ""} onChange={(e) => updScene(i, { conflito: e.target.value })} /></label>
            <label>Virada<textarea rows={2} value={c.virada ?? ""} onChange={(e) => updScene(i, { virada: e.target.value })} /></label>
          </div>
          <label>Batidas <span className="muted">(uma por linha)</span>
            <textarea rows={Math.max(2, (c.batidas?.length ?? 0) + 1)} value={(c.batidas ?? []).join("\n")} onChange={(e) => updScene(i, { batidas: e.target.value.split("\n") })} />
          </label>
        </div>
      ))}
      <button className="nc-add-scene" onClick={() => upd({ cenas: [...plan.cenas, { titulo: "Nova cena", palavras: 600, batidas: [] }] })}><IconPlus size={14} /> Adicionar cena</button>

      <div className="nc-scene-grid two">
        <label>Fios a retomar <span className="muted">(um por linha)</span><textarea rows={3} value={(plan.fios ?? []).join("\n")} onChange={(e) => upd({ fios: e.target.value.split("\n") })} /></label>
        <label>Gancho final<textarea rows={3} value={plan.gancho ?? ""} onChange={(e) => upd({ gancho: e.target.value })} /></label>
      </div>

      <div className="nc-replan">
        <input value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Pedir outro plano: o que mudar? (ex.: comece pela Zara, corte a cena da taverna)" maxLength={2000} />
        <button disabled={busy} onClick={() => onAct(() => api.post(`/chapter-jobs/${job.id}/replan`, { instruction: ask.trim() || undefined }).then(() => setAsk("")))}><IconRefresh size={15} /> Outro plano</button>
      </div>

      <div className="nc-actions">
        {dirty && <button disabled={busy} onClick={() => onAct(async () => { await save(); setDirty(false); })}><IconPencil size={15} /> Salvar alterações</button>}
        <button className="primary" disabled={busy} onClick={() => onAct(async () => { if (dirty) await save(); await api.post(`/chapter-jobs/${job.id}/write`, {}); })}>
          <IconSparkles size={15} /> Aprovar plano e escrever{est ? ` · ~${usd(est.writeUsd)}` : ""}
        </button>
        <span className="grow" />
        <button className="nc-danger" disabled={busy} onClick={onDiscard}><IconTrash size={15} /> Descartar</button>
      </div>
      {job.progress.length > 0 && <Collapsible title="Como o plano foi feito"><StepList steps={job.progress} /></Collapsible>}
    </div>
  );
}

// ───────────────────────── 3. pronto para aprovar ─────────────────────────

/** Antes de reescrever com as anotações: as perguntas sobre o mundo que só o autor responde. */
function RewriteCheck({ job, busy, onAct }: { job: Job; busy: boolean; onAct: (fn: () => Promise<unknown>) => Promise<void> }) {
  const rc = job.brief.rewriteCheck;
  const [ans, setAns] = useState<Record<number, string>>({});
  const started = useRef<string | null>(null);
  const go = (decisoes?: { pergunta: string; resposta: string; onde?: string }[]) => onAct(() => api.post(`/chapter-jobs/${job.id}/write`, { comAnotacoes: true, decisoes }));
  // nada depende do autor: segue direto para a reescrita
  useEffect(() => {
    if (rc?.status === "done" && !(rc.decisoes?.length) && started.current !== job.id && !busy) { started.current = job.id; void go(); }
  }, [rc?.status, rc?.decisoes?.length]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!rc) return null;
  if (rc.status === "running") return <div className="nc-rc"><IconLoader2 size={16} className="spin" /> Separando as anotações que dependem de uma decisão sua sobre o mundo…</div>;
  if (rc.status === "failed") return (
    <div className="nc-rc err"><b>Não consegui separar as anotações</b> <span className="muted">({rc.error})</span>
      <div className="nc-rc-foot"><button className="primary" disabled={busy} onClick={() => void go()}>Reescrever mesmo assim</button>
        <button disabled={busy} onClick={() => onAct(() => api.post(`/chapter-jobs/${job.id}/rewrite-check`, {}))}>Tentar de novo</button></div>
    </div>
  );
  const ds = rc.decisoes ?? [];
  if (!ds.length) return <div className="nc-rc"><IconLoader2 size={16} className="spin" /> Nenhuma anotação depende de você. Começando a reescrita…</div>;
  const answered = ds.filter((_, i) => ans[i]?.trim()).length;
  return (
    <div className="nc-rc">
      <div className="nc-rc-head"><b>Antes de reescrever: {ds.length === 1 ? "1 decisão sua" : `${ds.length} decisões suas`} sobre o mundo</b>
        <span className="muted">O Escritor não deve inventar isto. O que você responder vira decisão na bíblia e chega a ele como fato; o que ficar em branco, ele resolve sem inventar.</span></div>
      {ds.map((d, i) => (
        <div key={i} className="nc-rc-q">
          <div className="nc-rc-p">{d.pergunta}</div>
          {d.por_que && <div className="muted nc-rc-why">{d.por_que}{d.anotacoes.length ? ` · anotações ${d.anotacoes.join(", ")}` : ""}{d.onde ? ` · fica em: ${d.onde}` : ""}</div>}
          {d.opcoes.length > 0 && <div className="nc-rc-opts">{d.opcoes.map((o, k) => <button key={k} className={ans[i] === o ? "on" : ""} onClick={() => setAns({ ...ans, [i]: o })}>{o}</button>)}</div>}
          <textarea rows={2} value={ans[i] ?? ""} placeholder="Sua resposta (ou escolha uma opção acima e ajuste)" onChange={(e) => setAns({ ...ans, [i]: e.target.value })} />
        </div>
      ))}
      <div className="nc-rc-foot">
        <button className="primary" disabled={busy} onClick={() => void go(ds.map((d, i) => ({ pergunta: d.pergunta, resposta: ans[i] ?? "", onde: d.onde })))}>
          <IconPencil size={15} /> {answered ? `Salvar ${answered} ${answered === 1 ? "resposta" : "respostas"} e reescrever` : "Reescrever sem responder"}
        </button>
      </div>
    </div>
  );
}

function ReadyView({ job, busy, onAct, onApproved, onDiscard }: {
  job: Job; busy: boolean; onAct: (fn: () => Promise<unknown>) => Promise<void>; onApproved: (nodeId: string) => void; onDiscard: () => void;
}) {
  const hasFinal = !!job.final && job.final !== job.draft;
  const [tab, setTab] = useState<"final" | "draft">(hasFinal ? "final" : "draft");
  const [title, setTitle] = useState(job.plan?.titulo || job.brief.title || "");
  const text = (tab === "final" ? job.final : job.draft) ?? "";
  const dw = countWords(job.draft ?? ""), fw = countWords(job.final ?? "");
  const byAgent = useMemo(() => {
    const m = new Map<string, ReviewItem[]>();
    for (const r of job.review) { if (!m.has(r.agent)) m.set(r.agent, []); m.get(r.agent)!.push(r); }
    return [...m.entries()];
  }, [job.review]);

  return (
    <div className="nc-card">
      <div className="nc-ready-head">
        <label className="grow">Título do capítulo<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></label>
      </div>
      <div className="nc-tabs">
        {hasFinal && <button className={tab === "final" ? "on" : ""} onClick={() => setTab("final")}>Versão do Editor-chefe <span className="muted">{fmt(fw)} palavras</span></button>}
        <button className={tab === "draft" ? "on" : ""} onClick={() => setTab("draft")}>Rascunho do Escritor <span className="muted">{fmt(dw)} palavras</span></button>
      </div>
      {tab === "final" && job.editorNotes && (
        <div className="nc-notes"><b>O que o Editor-chefe mudou</b><Prose text={job.editorNotes.split("\n").map((l) => l.replace(/^-\s*/, "• ")).join("\n")} /></div>
      )}
      <div className="nc-text"><Prose text={text} /></div>
      {(job.brief.emAberto?.length ?? 0) > 0 && (
        <div className="nc-open">
          <b>O Escritor deixou em aberto ({job.brief.emAberto!.length})</b>
          <p className="muted">Fatos do mundo que não estavam definidos nas fichas. Ele não inventou: resolveu a cena sem eles. Responda em "Reescrever com estas anotações" ou registre nas fichas.</p>
          <ul>{job.brief.emAberto!.map((o, i) => <li key={i}>{o}</li>)}</ul>
        </div>
      )}
      <RewriteCheck job={job} busy={busy} onAct={onAct} />
      {byAgent.length > 0 && (
        <Collapsible title={`O que os revisores apontaram no rascunho (${job.review.length})`}>
          {byAgent.map(([k, list]) => (
            <div key={k} className="nc-rv-group">
              <div className="nc-rv-title"><span className="rv-dot" style={{ background: AGENT_META[k]?.color }} /> {AGENT_META[k]?.label ?? k} · {list.length}</div>
              {list.map((r, i) => (
                <div key={i} className={`nc-rv sev-${r.severity}`}>
                  {r.quote && <div className="rv-quote">“{r.quote}”</div>}
                  <div>{r.message}</div>
                </div>
              ))}
            </div>
          ))}
        </Collapsible>
      )}
      <Collapsible title="Etapas e custos"><StepList steps={job.progress} /></Collapsible>
      <div className="nc-actions">
        <button className="primary" disabled={busy || !title.trim()} onClick={() => onAct(async () => {
          const r = await api.post<{ node: { id: string } }>(`/chapter-jobs/${job.id}/approve`, { version: tab, title: title.trim() });
          onApproved(r.node.id);
        })}>
          <IconCheck size={15} /> Aprovar {tab === "final" ? "esta versão" : "o rascunho"} e colocar no livro
        </button>
        {(job.review.length > 0 || (job.brief.emAberto?.length ?? 0) > 0) && job.draft && (
          <button disabled={busy || job.brief.rewriteCheck?.status === "running"} onClick={() => onAct(() => api.post(`/chapter-jobs/${job.id}/rewrite-check`, {}))}
            title={`O Escritor reescreve cada cena a partir da versão anterior, resolvendo as ${job.review.length} anotações dos revisores. Depois os revisores e o Editor-chefe passam de novo (gasta de novo).`}>
            <IconPencil size={15} /> Reescrever com estas anotações
          </button>
        )}
        <button disabled={busy} onClick={() => onAct(() => api.post(`/chapter-jobs/${job.id}/write`, {}))} title="Escreve tudo de novo do zero com o mesmo plano, sem as anotações (gasta de novo)"><IconRefresh size={15} /> Escrever de novo</button>
        <span className="grow" />
        <button className="nc-danger" disabled={busy} onClick={onDiscard}><IconTrash size={15} /> Descartar</button>
      </div>
      <p className="muted nc-small">As duas versões ficam salvas em "Versões" no capítulo, para você comparar ou voltar atrás.</p>
    </div>
  );
}

interface Planned { id: string; number: number; title: string; pov: string; scenes: number; approved: number; ready: boolean; inProgress: boolean; job_id: string | null; }
/** Atalho para escrever um capítulo planejado no Roteiro: o plano já vem das cenas aprovadas. */
function FromOutline({ projectId, onCreated, onError }: { projectId: string; onCreated: (id: string) => void; onError: (m: string | null) => void }) {
  const [list, setList] = useState<Planned[]>([]);
  const [sel, setSel] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get<{ chapters: Planned[] }>(`/projects/${projectId}/outline/planned`).then((r) => { setList(r.chapters); setSel(r.chapters.find((c) => c.ready && !c.inProgress)?.id ?? ""); }).catch(() => setList([])); }, [projectId]);
  if (!list.length) return null;
  const c = list.find((x) => x.id === sel);
  return (
    <div className="nc-card nc-form nc-outline">
      <h3>Escrever um capítulo do Roteiro</h3>
      <p className="muted nc-small">O plano vem das cenas aprovadas no Roteiro, cada uma com o roteiro completo (quem está em cena e como chega, o que cada um sabe, o que não pode ser revelado, regras do mundo, tratamento). O Planejador não é chamado.</p>
      <div className="nc-row">
        <label className="grow">Capítulo planejado
          <select value={sel} onChange={(e) => setSel(e.target.value)}>
            <option value="">— escolha —</option>
            {list.map((x) => <option key={x.id} value={x.id} disabled={!x.ready && !x.inProgress}>
              Cap. {x.number} — {x.title}{x.inProgress ? " (em andamento)" : x.ready ? ` (${x.scenes} cenas aprovadas)` : x.scenes ? " (roteiro não aprovado)" : " (sem roteiro)"}
            </option>)}
          </select>
        </label>
        {c?.inProgress && c.job_id ? <Link className="nc-btn-link" to={`/worlds/${projectId}/manuscrito/novo-capitulo/${c.job_id}`}>Ver o capítulo em andamento</Link>
          : <button className="primary" disabled={!c?.ready || busy} onClick={async () => {
              setBusy(true); onError(null);
              try { const r = await api.post<{ job: { id: string } }>(`/projects/${projectId}/outline/chapters/${sel}/write`, {}); onCreated(r.job.id); }
              catch (e) { onError(errMsg(e)); } finally { setBusy(false); }
            }}>Escrever este capítulo</button>}
        <Link className="nc-btn-link" to={`/worlds/${projectId}/criacao/roteiro?aba=capitulos${c ? `&cap=${c.number}` : ""}`}>Abrir o Roteiro</Link>
      </div>
      <p className="muted nc-small">Ou escreva um capítulo livre logo abaixo, como antes.</p>
    </div>
  );
}

// ───────────────────────── 4. aprovado + Arquivista ─────────────────────────

function ApprovedView({ job, base, busy, onAct }: { job: Job; base: string; busy: boolean; onAct: (fn: () => Promise<unknown>) => Promise<void> }) {
  const a = job.archive;
  const p = a?.proposal;
  const [sel, setSel] = useState<{ resumo: boolean; novas: Set<number>; atualizacoes: Set<number>; eventos: Set<number> }>(
    { resumo: true, novas: new Set(), atualizacoes: new Set(), eventos: new Set() });
  const [cont, setCont] = useState({ estados: true, revelacoes: true, promessas: true });
  useEffect(() => {
    const idx = <T,>(l: T[], ok: (x: T) => boolean) => new Set(l.map((x, i) => (ok(x) ? i : -1)).filter((i) => i >= 0));
    if (p) setSel({ resumo: !!p.resumo, novas: idx(p.novas_fichas, (f) => !f.existe), atualizacoes: idx(p.atualizacoes, (a) => a.encontrada !== false), eventos: new Set(p.eventos.map((_, i) => i)) });
  }, [p]);
  const tog = (k: "novas" | "atualizacoes" | "eventos", i: number) => setSel((s) => { const n = new Set(s[k]); if (n.has(i)) n.delete(i); else n.add(i); return { ...s, [k]: n }; });

  return (
    <>
      <div className="nc-card nc-ok">
        <IconBook2 size={20} /> <span className="grow"><b>O capítulo entrou no livro.</b> Ele está como rascunho no Manuscrito, com o rascunho do Escritor nas Versões.</span>
        {job.nodeId && <Link className="nc-btn-link" to={`${base}/${job.nodeId}`}>Abrir no Manuscrito</Link>}
      </div>

      <div className="nc-card">
        <h3><IconArchive size={18} /> Arquivista</h3>
        <p className="muted nc-small">Lê o capítulo aprovado e propõe o que atualizar no mundo: o resumo do capítulo, fichas novas, mudanças de estado de quem já existe e eventos. Nada muda sem você marcar.</p>
        {!a && <button className="primary" disabled={busy} onClick={() => onAct(() => api.post(`/chapter-jobs/${job.id}/archive`, {}))}><IconArchive size={15} /> Ler o capítulo e propor (~US$ 0,01)</button>}
        {a?.status === "running" && <div className="nc-live"><IconLoader2 size={16} className="spin" /> Lendo o capítulo…</div>}
        {a?.status === "failed" && (
          <div className="nc-err"><IconAlertTriangle size={15} /> {a.error}
            <button disabled={busy} onClick={() => onAct(() => api.post(`/chapter-jobs/${job.id}/archive`, {}))}>Tentar de novo</button></div>
        )}
        {a?.status === "applied" && a.applied && (
          <div className="nc-applied"><IconCheck size={16} /> Aplicado: {a.applied.resumo ? "resumo, " : ""}{a.applied.novas} fichas novas, {a.applied.atualizacoes} anotações, {a.applied.eventos} eventos{a.applied.estados ? `, ${a.applied.estados} estados` : ""}{a.applied.revelacoes ? `, ${a.applied.revelacoes} revelações` : ""}{a.applied.promessas ? `, ${a.applied.promessas} promessas` : ""}
            {a.applied.ignoradas ? <span className="muted"> ({a.applied.ignoradas} ignorados: já existiam ou a ficha não foi encontrada)</span> : null}</div>
        )}
        {a?.status === "ready" && p && (
          <div className="nc-arch">
            {p.resumo && (
              <label className="nc-check"><input type="checkbox" checked={sel.resumo} onChange={(e) => setSel((s) => ({ ...s, resumo: e.target.checked }))} />
                <span><b>Resumo do capítulo</b><br />{p.resumo}</span></label>
            )}
            {p.novas_fichas.length > 0 && <div className="nc-label">Fichas novas</div>}
            {p.novas_fichas.map((f, i) => (
              <label key={i} className={`nc-check${f.existe ? " off" : ""}`}><input type="checkbox" disabled={f.existe} checked={sel.novas.has(i)} onChange={() => tog("novas", i)} />
                <span>{f.existe && <span className="nc-tag">já existe</span>}<b>{f.titulo}</b> <span className="muted">· {f.tipo}{f.apelidos?.length ? ` · também ${f.apelidos.join(", ")}` : ""}</span><br />{f.resumo}</span></label>
            ))}
            {p.atualizacoes.length > 0 && <div className="nc-label">Anotar nas fichas existentes</div>}
            {p.atualizacoes.map((u, i) => (
              <label key={i} className={`nc-check${u.encontrada === false ? " off" : ""}`}><input type="checkbox" disabled={u.encontrada === false} checked={sel.atualizacoes.has(i)} onChange={() => tog("atualizacoes", i)} />
                <span>{u.encontrada === false && <span className="nc-tag">ficha não encontrada</span>}<b>{u.ficha}</b>: {u.nota}</span></label>
            ))}
            {p.eventos.length > 0 && <div className="nc-label">Eventos</div>}
            {p.eventos.map((ev, i) => (
              <label key={i} className="nc-check"><input type="checkbox" checked={sel.eventos.has(i)} onChange={() => tog("eventos", i)} />
                <span><b>{ev.titulo}</b>{ev.quando ? <span className="muted"> · {ev.quando}</span> : null}<br />{ev.descricao}{ev.participantes?.length ? <span className="muted"> — {ev.participantes.join(", ")}</span> : null}</span></label>
            ))}
            {(p.estados?.length || p.revelacoes?.length || p.promessas?.length) ? <div className="nc-label">Continuidade{p.capitulo ? ` (fim do capítulo ${p.capitulo})` : ""}</div> : null}
            {p.estados && p.estados.length > 0 && (
              <label className="nc-check"><input type="checkbox" checked={cont.estados} onChange={(e) => setCont({ ...cont, estados: e.target.checked })} />
                <span><b>Estado dos personagens</b>{p.estados.map((e, i) => <span key={i}><br />{e.personagem}: {[e.onde, e.fisico, e.emocional, e.poder && `poder: ${e.poder}`, e.itens && `com: ${e.itens}`, e.sabe && `sabe: ${e.sabe}`].filter(Boolean).join(" · ")}</span>)}</span></label>
            )}
            {p.revelacoes && p.revelacoes.length > 0 && (
              <label className="nc-check"><input type="checkbox" checked={cont.revelacoes} onChange={(e) => setCont({ ...cont, revelacoes: e.target.checked })} />
                <span><b>Quem descobriu o quê</b>{p.revelacoes.map((r, i) => <span key={i}><br />{r.quem === "leitor" ? "O leitor" : r.quem} descobriu: {r.segredo}</span>)}</span></label>
            )}
            {p.promessas && p.promessas.length > 0 && (
              <label className="nc-check"><input type="checkbox" checked={cont.promessas} onChange={(e) => setCont({ ...cont, promessas: e.target.checked })} />
                <span><b>Promessas</b>{p.promessas.map((r, i) => <span key={i}><br />{r.titulo}: {r.acao}</span>)}</span></label>
            )}
            {!p.resumo && !p.novas_fichas.length && !p.atualizacoes.length && !p.eventos.length && !p.estados?.length && <p className="muted">O Arquivista não achou nada para atualizar.</p>}
            <div className="nc-actions">
              <button className="primary" disabled={busy} onClick={() => onAct(() => api.post(`/chapter-jobs/${job.id}/archive/apply`, {
                resumo: sel.resumo, novas: [...sel.novas], atualizacoes: [...sel.atualizacoes], eventos: [...sel.eventos], ...cont,
              }))}><IconCheck size={15} /> Aplicar o que está marcado</button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
