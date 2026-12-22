// Fundação do livro: trilha de etapas (perguntas com opções da IA) → fichas, Guia de Estilo, storyline, esqueleto e Consultor.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  IconCheck, IconLoader2, IconAlertTriangle, IconWand, IconPlus, IconTrash, IconArrowUp, IconArrowDown, IconBook2,
  IconSparkles, IconListDetails, IconUserPlus, IconAbc, IconChevronRight, IconClock, IconRefresh,
} from "@tabler/icons-react";
import { api, ApiError } from "../../lib/api";
import { QuestionCard, splitRole, type FQ } from "./QuestionCard";

interface Beat { key: string; name: string; desc: string; pct: number; tension: number; }
interface Structure { key: string; name: string; summary: string; bestFor: string; beats: Beat[]; }
interface Build { status: "running" | "done" | "failed"; fichas?: number; relacoes?: number; error?: string; stale?: boolean; costUsd?: number; guide?: boolean; }
interface StageInfo { key: string; title: string; intro: string; depth: "rapido" | "completo"; total: number; answered: number; later: number; build: Build | null; }
interface Chapter { numero?: number; titulo: string; resumo: string; pov: string; momento: string; objetivo: string; virada: string; }
interface Pend { etapa: string; gravidade: "alta" | "media" | "baixa"; problema: string; sugestao: string; resolvida: boolean; }
interface FData {
  builds?: Record<string, Build>; storyline?: string; outline?: Chapter[]; outlineJob?: { status: string; error?: string };
  outlineApplied?: { count: number }; review?: { status: string; items?: Pend[]; error?: string }; recommendation?: { key: string; motivo: string };
}
interface FResp {
  foundation: { id: string; depth: Record<string, string>; extraCast: string[]; structure: string | null; data: FData } | null;
  stages: StageInfo[]; structures: Structure[]; nameClashes: { a: string; b: string; motivo: string }[];
}

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error)?.message ?? String(e));
const BUILDABLE = new Set(["semente", "premissa", "mundo", "linguistica", "personagens", "storyline"]);
const BUILD_LABEL: Record<string, string> = {
  semente: "Gerar Guia de Estilo e premissa", premissa: "Gerar Guia de Estilo e premissa", mundo: "Gerar fichas do mundo",
  linguistica: "Gerar idiomas, glossário e regras de nomes", personagens: "Gerar fichas dos personagens", storyline: "Gerar a storyline",
};

/** Curva da estrutura: tensão ao longo do livro, com os momentos numerados. */
export function StructureCurve({ s, answered, big }: { s: Structure; answered?: Set<string>; big?: boolean }) {
  const W = big ? 760 : 220, H = big ? 200 : 64, pad = big ? 22 : 6;
  const pts = s.beats.map((b) => [pad + b.pct * (W - pad * 2), H - pad - b.tension * (H - pad * 2)] as const);
  const path = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={big ? "fd-curve big" : "fd-curve"} role="img" aria-label={`Curva de tensão: ${s.name}`}>
      <path d={`${path} L${pts[pts.length - 1][0]},${H - pad} L${pts[0][0]},${H - pad} Z`} className="fd-curve-fill" />
      <path d={path} className="fd-curve-line" />
      {pts.map(([x, y], i) => {
        const b = s.beats[i];
        const done = answered?.has(`beat.${s.key}.${b.key}`);
        return (
          <g key={b.key}>
            <circle cx={x} cy={y} r={big ? 9 : 2.6} className={done ? "fd-dot done" : "fd-dot"}><title>{b.name}</title></circle>
            {big && <text x={x} y={y + 3.5} textAnchor="middle" className="fd-dot-n">{i + 1}</text>}
          </g>
        );
      })}
    </svg>
  );
}

export function FoundationView({ projectId }: { projectId: string }) {
  const { stage: stageParam } = useParams();
  const navigate = useNavigate();
  const [f, setF] = useState<FResp | null>(null);
  const [questions, setQuestions] = useState<FQ[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const stage = stageParam ?? "semente";
  const base = `/worlds/${projectId}/fundacao`;

  const loadF = useCallback(async () => {
    try { setF(await api.get<FResp>(`/projects/${projectId}/foundation`)); } catch (e) { setErr(errMsg(e)); }
  }, [projectId]);
  const loadQ = useCallback(async () => {
    if (["esqueleto", "consultor"].includes(stage)) { setQuestions([]); return; }
    try { setQuestions((await api.get<{ questions: FQ[] }>(`/projects/${projectId}/foundation/stage/${stage}`)).questions); } catch (e) { setErr(errMsg(e)); }
  }, [projectId, stage]);
  useEffect(() => { void loadF(); }, [loadF]);
  useEffect(() => { setQuestions(null); setCurrent(null); setErr(null); void loadQ(); }, [loadQ]);

  // tarefas em segundo plano (gerar etapa, esqueleto, consultor): acompanha a cada 2,5 s
  const d = f?.foundation?.data;
  const running = !!d && (Object.values(d.builds ?? {}).some((b) => b?.status === "running") || d.outlineJob?.status === "running" || d.review?.status === "running");
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => void loadF(), 2500);
    return () => window.clearInterval(t);
  }, [running, loadF]);

  const info = f?.stages.find((s) => s.key === stage);
  const next = useMemo(() => (questions ?? []).find((q) => !q.answer || q.answer.status === "pending"), [questions]);
  const active = (questions ?? []).find((q) => q.key === current) ?? next ?? null;

  const clashWith = useCallback((name: string) => {
    const n = name.trim().split(/\s+/)[0].toLowerCase();
    const hit = (f?.nameClashes ?? []).find((c) => c.a.toLowerCase() === n || c.b.toLowerCase() === n);
    return hit ? (hit.a.toLowerCase() === n ? hit.b : hit.a) : null;
  }, [f]);

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(label); setErr(null);
    try { await fn(); await Promise.all([loadF(), loadQ()]); } catch (e) { setErr(errMsg(e)); } finally { setBusy(null); }
  }

  if (err && !f) return <div className="fd-page"><div className="nc-err"><IconAlertTriangle size={16} /> {err}</div></div>;
  if (!f) return <div className="fd-page"><p className="muted"><IconLoader2 size={16} className="spin" /> Carregando a Fundação…</p></div>;
  if (!f.foundation) return <div className="fd-page"><p className="muted">Este mundo não tem Fundação. Ela é criada junto com um mundo novo, na tela inicial ("Criar do zero com IA").</p></div>;

  const totalQ = f.stages.reduce((s, x) => s + x.total, 0), doneQ = f.stages.reduce((s, x) => s + x.answered, 0);
  const structure = f.structures.find((s) => s.key === f.foundation!.structure) ?? null;
  const answeredKeys = new Set((questions ?? []).filter((q) => q.answer?.status === "answered").map((q) => q.key));

  return (
    <div className="fd-layout">
      <aside className="fd-rail">
        <div className="fd-rail-head">
          <b>Fundação do livro</b>
          <div className="fd-total"><div style={{ width: `${totalQ ? (doneQ / totalQ) * 100 : 0}%` }} /></div>
          <span className="muted">{doneQ} de {totalQ} perguntas</span>
        </div>
        {f.stages.map((s, i) => {
          const pct = s.total ? Math.round((s.answered / s.total) * 100) : s.key === "esqueleto" ? (d?.outlineApplied ? 100 : d?.outline?.length ? 50 : 0) : s.key === "consultor" ? (d?.review?.status === "done" ? 100 : 0) : 0;
          return (
            <Link key={s.key} to={`${base}/${s.key}`} className={`fd-step${s.key === stage ? " on" : ""}`}>
              <span className={`fd-step-n${pct === 100 ? " done" : ""}`}>{pct === 100 ? <IconCheck size={13} /> : i + 1}</span>
              <span className="grow">
                <span className="fd-step-t">{s.title}</span>
                <span className="fd-step-bar"><span style={{ width: `${pct}%` }} /></span>
                <span className="muted fd-step-meta">
                  {s.total ? `${s.answered}/${s.total}` : ""}{s.later ? ` · ${s.later} pendente${s.later > 1 ? "s" : ""}` : ""}
                  {s.build?.status === "done" ? (s.build.stale ? " · desatualizada" : " · gerada") : s.build?.status === "running" ? " · gerando…" : ""}
                </span>
              </span>
            </Link>
          );
        })}
        {d?.outlineApplied && <Link className="binder-next" to={`/worlds/${projectId}/manuscrito`}><IconBook2 size={15} /> Ir para o Manuscrito</Link>}
      </aside>

      <section className="fd-main">
        <header className="fd-head">
          <div className="grow">
            <h2>{info?.title}</h2>
            <p className="muted">{info?.intro || (stage === "esqueleto" ? "Os momentos da estrutura distribuídos em capítulos — depois eles viram capítulos no Manuscrito." : "Um editor experiente lê toda a fundação e aponta furos antes de você escrever.")}</p>
          </div>
          {info && info.total > 0 && (
            <div className="fd-depth" role="group" aria-label="profundidade">
              {(["rapido", "completo"] as const).map((dp) => (
                <button key={dp} className={info.depth === dp ? "on" : ""} disabled={!!busy}
                  onClick={() => act("depth", () => api.put(`/projects/${projectId}/foundation/settings`, { stage, depth: dp }))}>
                  {dp === "rapido" ? "Rápido" : "Completo"}
                </button>
              ))}
            </div>
          )}
        </header>
        {err && <div className="nc-err"><IconAlertTriangle size={16} /> {err}</div>}

        {stage === "storyline" && (
          <StructurePicker projectId={projectId} f={f} structure={structure} answered={answeredKeys} busy={!!busy}
            onPick={(key) => act("structure", () => api.put(`/projects/${projectId}/foundation/settings`, { structure: key }))} onRefresh={loadF} />
        )}

        {stage === "esqueleto" && <OutlinePanel projectId={projectId} f={f} structure={structure} onChanged={loadF} />}
        {stage === "consultor" && <ConsultantPanel projectId={projectId} f={f} onChanged={loadF} base={base} />}

        {!["esqueleto", "consultor"].includes(stage) && !(stage === "storyline" && !structure && false) && (
          <>
            {stage === "personagens" && <CastBar projectId={projectId} f={f} onChanged={() => act("cast", async () => undefined)} />}
            {stage === "linguistica" && <NameGenerator projectId={projectId} />}
            {(f.nameClashes.length > 0 && (stage === "personagens" || stage === "linguistica")) && (
              <div className="fq-warn"><IconAlertTriangle size={14} /> Nomes parecidos: {f.nameClashes.map((c) => `${c.a} × ${c.b}`).join(" · ")}</div>
            )}

            {questions === null && <p className="muted"><IconLoader2 size={16} className="spin" /> Carregando perguntas…</p>}
            {questions && active && <QuestionCard key={active.key} projectId={projectId} stage={stage} question={active} clashWith={clashWith}
              onSaved={() => { setCurrent(null); void loadQ(); void loadF(); }} />}
            {questions && !active && questions.length > 0 && (
              <div className="fd-done"><IconCheck size={18} /> Todas as perguntas desta etapa foram respondidas. Aprofunde, gere as fichas ou siga para a próxima etapa.</div>
            )}

            <div className="fd-stage-actions">
              {BUILDABLE.has(stage) && (
                <button className="primary" disabled={!!busy || info?.build?.status === "running" || (stage === "storyline" && !structure)}
                  onClick={() => act("build", () => api.post(`/projects/${projectId}/foundation/build`, { stage }))}>
                  {info?.build?.status === "running" ? <IconLoader2 size={15} className="spin" /> : <IconWand size={15} />}
                  {info?.build?.status === "done" ? (info.build.stale ? "Atualizar com as respostas novas" : "Gerar de novo") : BUILD_LABEL[stage]}
                </button>
              )}
              <button disabled={!!busy} onClick={() => act("followups", () => api.post(`/projects/${projectId}/foundation/followups`, { stage }))}>
                {busy === "followups" ? <IconLoader2 size={15} className="spin" /> : <IconSparkles size={15} />} Aprofundar (perguntas extras)
              </button>
              <span className="grow" />
              {nextStage(stage) && <button onClick={() => navigate(`${base}/${nextStage(stage)}`)}>Próxima etapa <IconChevronRight size={15} /></button>}
            </div>
            {info?.build && <BuildStatus b={info.build} />}

            {questions && questions.length > 0 && (
              <div className="fd-qlist">
                <div className="nc-label">Perguntas desta etapa</div>
                {questions.map((q) => {
                  const { role, text } = splitRole(q.q);
                  const st = q.answer?.status;
                  return (
                    <button key={q.key} className={`fd-qrow${active?.key === q.key ? " on" : ""} st-${st ?? "none"}`} onClick={() => { setCurrent(q.key); window.scrollTo?.({ top: 0 }); }}>
                      <span className="fd-qrow-ico">{st === "answered" ? <IconCheck size={14} /> : st === "later" ? <IconClock size={14} /> : <span className="fd-qrow-dot" />}</span>
                      <span className="grow">
                        <span className="fd-qrow-q">{role ? <b>{role} · </b> : null}{text}</span>
                        {st === "answered" && <span className="fd-qrow-a">{q.answer!.choice}</span>}
                      </span>
                      {q.kind === "followup" && <span className="fq-role extra">extra</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

const ORDER = ["semente", "premissa", "mundo", "linguistica", "personagens", "storyline", "esqueleto", "consultor"];
const nextStage = (s: string) => ORDER[ORDER.indexOf(s) + 1];

function BuildStatus({ b }: { b: Build }) {
  if (b.status === "running") return <div className="fd-build muted"><IconLoader2 size={14} className="spin" /> O Arquiteto está montando as fichas desta etapa…</div>;
  if (b.status === "failed") return <div className="fd-build err"><IconAlertTriangle size={14} /> Não deu para gerar: {b.error}</div>;
  return (
    <div className={`fd-build${b.stale ? " stale" : ""}`}>
      <IconCheck size={14} /> {b.fichas ?? 0} fichas{b.relacoes ? `, ${b.relacoes} ligações` : ""}{b.guide ? " e o Guia de Estilo" : ""} atualizados no Universo.
      {b.stale && " Você mudou respostas depois disso — gere de novo para atualizar."}
    </div>
  );
}

function CastBar({ projectId, f, onChanged }: { projectId: string; f: FResp; onChanged: () => void }) {
  const [label, setLabel] = useState("");
  const cast = f.foundation?.extraCast ?? [];
  return (
    <div className="fd-cast">
      <span className="muted">Elenco: protagonista, antagonista e aliado (no modo completo, também mentor, laço afetivo e rival){cast.length ? ` + ${cast.join(", ")}` : ""}.</span>
      <div className="fd-cast-add">
        <input value={label} placeholder="Adicionar personagem (ex.: irmã da protagonista)" maxLength={80} onChange={(e) => setLabel(e.target.value)} />
        <button disabled={label.trim().length < 2} onClick={async () => { await api.put(`/projects/${projectId}/foundation/settings`, { addCast: label.trim() }); setLabel(""); onChanged(); }}>
          <IconUserPlus size={15} /> Adicionar
        </button>
      </div>
    </div>
  );
}

function NameGenerator({ projectId }: { projectId: string }) {
  const [kind, setKind] = useState("pessoas");
  const [culture, setCulture] = useState("");
  const [names, setNames] = useState<{ nome: string; nota: string; parecido: boolean }[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="fd-names">
      <div className="fd-names-row">
        <IconAbc size={18} /> <b>Gerador de nomes</b>
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          {["pessoas", "famílias ou sobrenomes", "lugares", "objetos e termos"].map((k) => <option key={k}>{k}</option>)}
        </select>
        <input value={culture} onChange={(e) => setCulture(e.target.value)} placeholder="cultura ou idioma (opcional)" maxLength={80} />
        <button disabled={loading} onClick={async () => {
          setLoading(true); setErr(null);
          try { setNames((await api.post<{ names: typeof names }>(`/projects/${projectId}/foundation/names`, { kind, culture: culture.trim() || undefined, count: 10 })).names); }
          catch (e) { setErr(errMsg(e)); } finally { setLoading(false); }
        }}>{loading ? <IconLoader2 size={14} className="spin" /> : <IconRefresh size={14} />} Gerar</button>
      </div>
      <p className="muted fd-small">Segue as regras de sonoridade e de nomes que você definir nesta etapa e evita nomes parecidos com os que já existem.</p>
      {err && <div className="fq-err">{err}</div>}
      {names.length > 0 && (
        <div className="fd-name-list">
          {names.map((n) => (
            <span key={n.nome} className={`fd-name${n.parecido ? " warn" : ""}`} title={n.parecido ? "Parecido com um nome que já existe" : n.nota}
              onClick={() => void navigator.clipboard?.writeText(n.nome)}>{n.nome}{n.nota ? <small> · {n.nota}</small> : null}{n.parecido ? " ⚠" : ""}</span>
          ))}
        </div>
      )}
    </div>
  );
}

function StructurePicker({ projectId, f, structure, answered, busy, onPick, onRefresh }: {
  projectId: string; f: FResp; structure: Structure | null; answered: Set<string>; busy: boolean; onPick: (k: string) => void; onRefresh: () => void;
}) {
  const [open, setOpen] = useState(!structure);
  const [loading, setLoading] = useState(false);
  const rec = f.foundation?.data.recommendation;
  useEffect(() => { if (!structure) setOpen(true); }, [structure]);
  return (
    <div className="fd-structure">
      {structure && !open && (
        <div className="fd-structure-chosen">
          <div className="grow"><b>{structure.name}</b> <span className="muted">— {structure.summary}</span></div>
          <button onClick={() => setOpen(true)}>Trocar estrutura</button>
        </div>
      )}
      {open && (
        <>
          <div className="fd-structure-top">
            <span className="muted">Escolha a estrutura do livro. Cada momento dela vira uma pergunta.</span>
            <button disabled={loading} onClick={async () => { setLoading(true); try { await api.post(`/projects/${projectId}/foundation/recommend`, {}); onRefresh(); } finally { setLoading(false); } }}>
              {loading ? <IconLoader2 size={14} className="spin" /> : <IconSparkles size={14} />} Recomendar para o meu livro
            </button>
          </div>
          {rec && <div className="fd-rec"><IconSparkles size={14} /> Recomendação: <b>{f.structures.find((s) => s.key === rec.key)?.name}</b> — {rec.motivo}</div>}
          <div className="fd-structures">
            {f.structures.map((s) => (
              <button key={s.key} className={`fd-struct${structure?.key === s.key ? " on" : ""}${rec?.key === s.key ? " rec" : ""}`} disabled={busy}
                onClick={() => { onPick(s.key); setOpen(false); }}>
                <StructureCurve s={s} />
                <b>{s.name}</b>
                <span className="muted">{s.summary}</span>
                <span className="fd-struct-best">Boa para: {s.bestFor}</span>
                <span className="muted fd-small">{s.beats.length} momentos</span>
              </button>
            ))}
          </div>
        </>
      )}
      {structure && (
        <div className="fd-structure-big">
          <StructureCurve s={structure} answered={answered} big />
          <ol className="fd-beats">
            {structure.beats.map((b) => <li key={b.key} className={answered.has(`beat.${structure.key}.${b.key}`) ? "done" : ""}><b>{b.name}</b> <span className="muted">~{Math.round(b.pct * 100)}%</span></li>)}
          </ol>
        </div>
      )}
      {f.foundation?.data.storyline && (
        <details className="fd-storyline"><summary>Storyline gerada</summary><p>{f.foundation.data.storyline}</p></details>
      )}
    </div>
  );
}

function OutlinePanel({ projectId, f, structure, onChanged }: { projectId: string; f: FResp; structure: Structure | null; onChanged: () => void }) {
  const d = f.foundation!.data;
  const [caps, setCaps] = useState<Chapter[]>(d.outline ?? []);
  const [dirty, setDirty] = useState(false);
  const [n, setN] = useState<number>(() => structure?.key === "murphy24" ? 24 : 20);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!dirty) setCaps(d.outline ?? []); }, [d.outline]); // eslint-disable-line react-hooks/exhaustive-deps
  const upd = (i: number, p: Partial<Chapter>) => { setCaps((c) => c.map((x, k) => (k === i ? { ...x, ...p } : x))); setDirty(true); };
  const move = (i: number, dlt: -1 | 1) => { const c = [...caps]; const j = i + dlt; if (j < 0 || j >= c.length) return; [c[i], c[j]] = [c[j], c[i]]; setCaps(c); setDirty(true); };
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setErr(null); try { await fn(); onChanged(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  const job = d.outlineJob;

  return (
    <div className="fd-outline">
      {!structure && <div className="fq-warn">Escolha a estrutura e responda os momentos na etapa Storyline antes — o esqueleto fica muito melhor.</div>}
      <div className="fd-outline-top">
        <label>Capítulos <input type="number" min={3} max={80} value={n} onChange={(e) => setN(Number(e.target.value))} /></label>
        <button className="primary" disabled={busy || job?.status === "running" || !!d.outlineApplied} onClick={() => run(() => api.post(`/projects/${projectId}/foundation/outline`, { chapters: n }))}>
          {job?.status === "running" ? <IconLoader2 size={15} className="spin" /> : <IconListDetails size={15} />} {caps.length ? "Montar de novo" : "Montar o esqueleto"}
        </button>
        {job?.status === "running" && <span className="muted">O Planejador está distribuindo a história nos capítulos…</span>}
        {job?.status === "failed" && <span className="fq-err">{job.error}</span>}
      </div>
      {err && <div className="nc-err">{err}</div>}
      {caps.length > 0 && (
        <>
          <div className="fd-caps">
            {caps.map((c, i) => (
              <div key={i} className="fd-cap">
                <div className="fd-cap-head">
                  <span className="nc-scene-n">{i + 1}</span>
                  <input className="grow" value={c.titulo} onChange={(e) => upd(i, { titulo: e.target.value })} disabled={!!d.outlineApplied} />
                  <input className="fd-cap-pov" value={c.pov} placeholder="ponto de vista" onChange={(e) => upd(i, { pov: e.target.value })} disabled={!!d.outlineApplied} />
                  {!d.outlineApplied && <>
                    <button className="nc-icon" onClick={() => move(i, -1)} disabled={i === 0}><IconArrowUp size={14} /></button>
                    <button className="nc-icon" onClick={() => move(i, 1)} disabled={i === caps.length - 1}><IconArrowDown size={14} /></button>
                    <button className="nc-icon" onClick={() => { setCaps(caps.filter((_, k) => k !== i)); setDirty(true); }}><IconTrash size={14} /></button>
                  </>}
                </div>
                {c.momento && <div className="fd-cap-beat">{c.momento}</div>}
                <textarea rows={3} value={c.resumo} onChange={(e) => upd(i, { resumo: e.target.value })} disabled={!!d.outlineApplied} />
                <div className="fd-cap-grid">
                  <label>Objetivo<input value={c.objetivo} onChange={(e) => upd(i, { objetivo: e.target.value })} disabled={!!d.outlineApplied} /></label>
                  <label>Virada<input value={c.virada} onChange={(e) => upd(i, { virada: e.target.value })} disabled={!!d.outlineApplied} /></label>
                </div>
              </div>
            ))}
          </div>
          {!d.outlineApplied && (
            <div className="nc-actions">
              <button onClick={() => { setCaps([...caps, { titulo: "Novo capítulo", resumo: "", pov: "", momento: "", objetivo: "", virada: "" }]); setDirty(true); }}><IconPlus size={15} /> Adicionar capítulo</button>
              {dirty && <button disabled={busy} onClick={() => run(async () => { await api.put(`/projects/${projectId}/foundation/outline`, { outline: caps }); setDirty(false); })}>Salvar alterações</button>}
              <span className="grow" />
              <button className="primary" disabled={busy} onClick={() => run(async () => {
                if (dirty) { await api.put(`/projects/${projectId}/foundation/outline`, { outline: caps }); setDirty(false); }
                await api.post(`/projects/${projectId}/foundation/outline/apply`, {});
              })}><IconBook2 size={15} /> Criar os {caps.length} capítulos no Manuscrito</button>
            </div>
          )}
          {d.outlineApplied && (
            <div className="fd-done"><IconCheck size={18} /> {d.outlineApplied.count} capítulos criados no Manuscrito, com resumo, ponto de vista, objetivo e virada.
              Abra o Manuscrito e use "Próximo capítulo com IA" para escrever cada um.
              <Link className="nc-btn-link" to={`/worlds/${projectId}/manuscrito`}>Abrir o Manuscrito</Link></div>
          )}
        </>
      )}
    </div>
  );
}

function ConsultantPanel({ projectId, f, onChanged, base }: { projectId: string; f: FResp; onChanged: () => void; base: string }) {
  const rv = f.foundation!.data.review;
  const [err, setErr] = useState<string | null>(null);
  const items = rv?.items ?? [];
  return (
    <div className="fd-consult">
      <div className="nc-actions">
        <button className="primary" disabled={rv?.status === "running"} onClick={async () => { setErr(null); try { await api.post(`/projects/${projectId}/foundation/review`, {}); onChanged(); } catch (e) { setErr(errMsg(e)); } }}>
          {rv?.status === "running" ? <IconLoader2 size={15} className="spin" /> : <IconSparkles size={15} />} {items.length ? "Pedir nova leitura" : "Pedir a leitura do Consultor"}
        </button>
        {rv?.status === "running" && <span className="muted">Lendo a fundação inteira…</span>}
      </div>
      {err && <div className="nc-err">{err}</div>}
      {rv?.status === "failed" && <div className="nc-err">{rv.error}</div>}
      {items.map((p, i) => (
        <div key={i} className={`fd-pend sev-${p.gravidade}${p.resolvida ? " done" : ""}`}>
          <div className="fd-pend-head">
            <span className={`rv-sev ${p.gravidade}`}>{p.gravidade === "alta" ? "importante" : p.gravidade === "media" ? "atenção" : "sugestão"}</span>
            <Link to={`${base}/${p.etapa}`} className="fq-role">{p.etapa}</Link>
            <span className="grow" />
            <label className="fd-small"><input type="checkbox" checked={p.resolvida} onChange={async (e) => { await api.put(`/projects/${projectId}/foundation/review/${i}`, { resolvida: e.target.checked }); onChanged(); }} /> resolvida</label>
          </div>
          <div>{p.problema}</div>
          {p.sugestao && <div className="rv-sug"><span className="muted">Sugestão:</span> {p.sugestao}</div>}
        </div>
      ))}
      {rv?.status === "done" && !items.length && <div className="fd-done"><IconCheck size={18} /> O Consultor não encontrou problemas relevantes.</div>}
    </div>
  );
}
