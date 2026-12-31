// Roteiro: a estrutura em camadas (arco → capítulos → cenas), cada uma aprovada pelo autor; o estado dos personagens
// capítulo a capítulo; segredos e promessas; e as sugestões do Diretor de elenco. Daqui sai o "Escrever este capítulo".
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  IconLoader2, IconAlertTriangle, IconCheck, IconPencil, IconTrash, IconArrowUp, IconArrowDown, IconPlus, IconWand, IconBook2,
  IconChevronDown, IconChevronRight, IconArrowBackUp, IconUsers, IconMessageCircle, IconX,
} from "@tabler/icons-react";
import { api, ApiError } from "../../lib/api";
import { ImpactCard } from "./StudioCards";
import "./roteiro.css";

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error)?.message ?? String(e));

interface Beat { key: string; name: string; desc: string; pct: number; tension: number; }
interface Structure { key: string; name: string; summary: string; bestFor: string; beats: Beat[]; }
interface ArcBeat { chave: string; nome: string; pct: number; resumo: string; capitulo: number | null; }
interface Present { nome: string; fisico?: string; emocional?: string; sabe?: string; nao_sabe?: string; quer?: string; esconde?: string; itens?: string; }
type Brief = Record<string, unknown> & { presentes?: Present[] };
interface Scene { id: string; number: number; title: string; status: string; brief: Brief; }
interface Batida { acao: string; subtexto?: string; sentidos?: string; }
interface Saida { nome: string; onde?: string; fisico?: string; emocional?: string; itens?: string; sabe?: string; }
interface Objeto { objeto: string; com?: string; onde?: string; }
interface CStep { sceneId: string; cap: number; cena: number; titulo: string; local: string; written: boolean; chars: { nome: string; entra?: Present; sai?: Saida }[]; objetos: Objeto[]; }
interface CIssue { gravidade: "alta" | "media" | "baixa"; tipo: string; texto: string; cap: number; cena: number; sceneId: string; nome?: string; }
interface Continuity { steps: CStep[]; issues: CIssue[]; filled: number; total: number; }
interface Chapter {
  id: string; number: number; title: string; pov: string; summary: string; change_end: string; beat: string; story_date: string; target_words: number | null;
  zoom: string; tension: number | null;
  status: string; notes: string; node_id: string | null; job_id: string | null; job_status: string | null; scenes: Scene[];
}
interface State { id: string; name: string; chapter_number: number; location: string; physical: string; emotional: string; power: string; items: string; knows: string; source: string; }
interface Secret { id: string; title: string; truth: string; known_by: { nome: string; desde: number }[]; reader_learns: number | null; status: string; }
interface Promise_ { id: string; title: string; kind: string; planted_chapter: number | null; payoff_chapter: number | null; status: string; notes: string; }
interface Job { id: string; kind: string; status: string; input: Record<string, unknown>; result: any; cost: number; error: string | null; created_at: string; }
interface Outline {
  arc: { structure: string | null; beats: ArcBeat[]; status: string; notes: string } | null; chapters: Chapter[]; states: State[]; secrets: Secret[]; promises: Promise_[];
  jobs: Job[]; jobLabels: Record<string, string>; structures: Structure[]; continuity?: Continuity;
}
type Tab = "arco" | "capitulos" | "continuidade" | "segredos" | "elenco" | "mudancas";

function Curve({ s, big }: { s: Structure; big?: boolean }) {
  const W = big ? 720 : 200, H = big ? 150 : 56, pad = big ? 16 : 5;
  const pts = s.beats.map((b) => [pad + b.pct * (W - pad * 2), H - pad - b.tension * (H - pad * 2)] as const);
  const d = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={big ? "rt-curve big" : "rt-curve"} role="img" aria-label={`Curva de tensão: ${s.name}`}>
      <path d={`${d} L${pts[pts.length - 1][0]},${H - pad} L${pts[0][0]},${H - pad} Z`} className="rt-curve-fill" />
      <path d={d} className="rt-curve-line" />
      {pts.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={big ? 5 : 2.4} className="rt-dot"><title>{s.beats[i].name}</title></circle>)}
    </svg>
  );
}

const Badge = ({ status }: { status: string }) => <span className={`rt-badge s-${status}`}>{status === "decidido" ? "Aprovado" : status === "proposta" ? "Proposta" : status}</span>;

export function RoteiroView({ projectId }: { projectId: string }) {
  const base = `/projects/${projectId}/outline`;
  const navigate = useNavigate();
  const [o, setO] = useState<Outline | null>(null);
  const [tab, setTab] = useState<Tab>(() => (new URLSearchParams(window.location.search).get("aba") as Tab) || "arco");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => { try { setO(await api.get<Outline>(base)); } catch (e) { setErr(errMsg(e)); } }, [base]);
  useEffect(() => { void load(); }, [load]);
  const running = o?.jobs.find((j) => j.status === "running");
  useEffect(() => { if (!running) return; const t = window.setInterval(() => void load(), 3000); return () => window.clearInterval(t); }, [running, load]);

  async function act(fn: () => Promise<unknown>) { setBusy(true); setErr(null); try { await fn(); await load(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } }
  const job = (kind: string, extra: Record<string, unknown> = {}) => act(() => api.post(`${base}/jobs`, { kind, ...extra }));

  if (!o) return <div className="rt-page">{err ? <div className="nc-err"><IconAlertTriangle size={16} /> {err}</div> : <p className="muted"><IconLoader2 size={16} className="spin" /> Carregando o roteiro…</p>}</div>;
  const lastFailed = o.jobs[0]?.status === "failed" ? o.jobs[0] : null;
  const checks = (kind: string) => (o.jobs.find((j) => j.kind === kind && j.status === "done")?.result?.checagens ?? []) as { gravidade: string; texto: string; capitulo?: number | null }[];
  const nOpenPromises = o.promises.filter((p) => p.status === "aberta" && !p.payoff_chapter).length;

  return (
    <div className="rt-page">
      <header className="rt-head">
        <div className="grow">
          <h2>Roteiro</h2>
          <p className="muted">A estrutura em camadas, cada uma aprovada por você antes da próxima. O roteiro das cenas é o que o Escritor segue ao escrever.</p>
        </div>
        <Link className="nc-btn-link" to={`/worlds/${projectId}/criacao`}><IconMessageCircle size={15} /> <span className="hide-mobile">Voltar para a conversa</span><span className="only-mobile">Conversa</span></Link>
      </header>
      <nav className="rt-tabs">
        {([["arco", "Arco"], ["capitulos", `Capítulos e cenas${o.chapters.length ? ` (${o.chapters.length})` : ""}`], ["continuidade", "Continuidade"],
          ["segredos", `Segredos e promessas${nOpenPromises ? ` ·${nOpenPromises}` : ""}`], ["elenco", "Elenco sugerido"], ["mudancas", "Mudanças"]] as [Tab, string][]).map(([k, l]) => (
          <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
        ))}
      </nav>
      {running && <div className="rt-running"><IconLoader2 size={15} className="spin" /> {running.kind === "elenco" ? "O Diretor de elenco" : "O Arquiteto"} está trabalhando: {o.jobLabels[running.kind]}… (pode levar alguns minutos)</div>}
      {lastFailed && !running && <div className="nc-err"><IconAlertTriangle size={15} /> {o.jobLabels[lastFailed.kind]} não deu certo: {lastFailed.error}</div>}
      {err && <div className="nc-err"><IconAlertTriangle size={15} /> {err}</div>}

      {tab === "arco" && <ArcTab o={o} busy={busy || !!running} checks={checks("arco")} onJob={job} onAct={act} base={base} />}
      {tab === "capitulos" && <ChaptersTab o={o} busy={busy || !!running} checks={[...checks("capitulos"), ...checks("cenas")]} onJob={job} onAct={act} base={base}
        onWrite={(id) => act(async () => { const r = await api.post<{ job: { id: string } }>(`${base}/chapters/${id}/write`, {}); navigate(`/worlds/${projectId}/manuscrito/novo-capitulo/${r.job.id}`); })} projectId={projectId} />}
      {tab === "continuidade" && <StatesTab o={o} onAct={act} base={base} />}
      {tab === "segredos" && <SecretsTab o={o} onAct={act} base={base} />}
      {tab === "elenco" && <CastingTab o={o} busy={busy || !!running} onJob={job} onAct={act} base={base} />}
      {tab === "mudancas" && <ChangesTab projectId={projectId} />}
    </div>
  );
}

function Checks({ list }: { list: { gravidade: string; texto: string; capitulo?: number | null }[] }) {
  if (!list.length) return null;
  return (
    <details className="rt-checks" open>
      <summary><IconAlertTriangle size={14} /> Checagens do Arquiteto ({list.length})</summary>
      {list.map((c, i) => <div key={i} className={`rt-check g-${c.gravidade}`}><span className="rt-sev">{c.gravidade === "alta" ? "importante" : c.gravidade === "media" ? "atenção" : "detalhe"}</span>{c.capitulo ? <b>Cap. {c.capitulo}:</b> : null} {c.texto}</div>)}
    </details>
  );
}

// ───────────── Arco ─────────────
function ArcTab({ o, busy, checks, onJob, onAct, base }: { o: Outline; busy: boolean; checks: any[]; onJob: (k: string, x?: Record<string, unknown>) => void; onAct: (f: () => Promise<unknown>) => void; base: string }) {
  const [pick, setPick] = useState<string>(o.arc?.structure ?? "");
  const [ask, setAsk] = useState("");
  const [beats, setBeats] = useState<ArcBeat[]>(o.arc?.beats ?? []);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (!dirty) setBeats(o.arc?.beats ?? []); }, [o.arc]); // eslint-disable-line react-hooks/exhaustive-deps
  const st = o.structures.find((s) => s.key === (o.arc?.structure ?? pick));
  const [choosing, setChoosing] = useState(!o.arc);
  return (
    <div className="rt-body">
      {(choosing || !o.arc) && (
        <>
          <p className="muted">Escolha a estrutura narrativa (o Condutor também pode recomendar na conversa). O Arquiteto escreve o que acontece neste livro em cada momento.</p>
          <div className="rt-structs">
            {o.structures.map((s) => (
              <button key={s.key} className={`rt-struct${pick === s.key ? " on" : ""}`} onClick={() => setPick(s.key)}>
                <Curve s={s} /><b>{s.name}</b><span className="muted">{s.summary}</span><span className="rt-small">Boa para: {s.bestFor}</span>
              </button>
            ))}
          </div>
          <div className="rt-row">
            <input className="grow" value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Pedido ao Arquiteto (opcional): ex. clímax no farol, final amargo" maxLength={2000} />
            <button className="primary" disabled={busy || !pick} onClick={() => { onJob("arco", { estrutura: pick, instrucao: ask.trim() || undefined }); setChoosing(false); }}><IconWand size={15} /> Pedir o arco ao Arquiteto</button>
          </div>
        </>
      )}
      {o.arc && !choosing && (
        <>
          <div className="rt-row">
            <b>{st?.name ?? o.arc.structure}</b> <Badge status={o.arc.status} />
            <span className="grow" />
            <button onClick={() => setChoosing(true)} disabled={busy}>Trocar estrutura / refazer</button>
            {dirty && <button onClick={() => onAct(async () => { await api.put(`${base}/arc`, { beats }); setDirty(false); })}>Salvar alterações</button>}
            {o.arc.status !== "decidido" && <button className="primary" disabled={busy} onClick={() => onAct(async () => { if (dirty) { await api.put(`${base}/arc`, { beats }); setDirty(false); } await api.post(`${base}/arc/approve`, {}); })}><IconCheck size={15} /> Aprovar o arco</button>}
          </div>
          {st && <Curve s={st} big />}
          <Checks list={checks} />
          <div className="rt-beats">
            {beats.map((b, i) => (
              <div key={i} className="rt-beat">
                <div className="rt-beat-head"><span className="rt-num">{i + 1}</span><b className="grow">{b.nome}</b><span className="muted rt-small">~{Math.round(b.pct * 100)}% · cap. {b.capitulo ?? "?"}</span></div>
                <textarea rows={2} value={b.resumo} onChange={(e) => { setBeats(beats.map((x, k) => (k === i ? { ...x, resumo: e.target.value } : x))); setDirty(true); }} />
              </div>
            ))}
          </div>
          {o.arc.status === "decidido" && !o.chapters.length && <div className="rt-next">Arco aprovado. Próximo passo: a lista de capítulos, na aba "Capítulos e cenas".</div>}
        </>
      )}
    </div>
  );
}

// ───────────── Capítulos e cenas ─────────────
const DESFECHO: Record<string, [string, string]> = {
  sim: ["Sim", "Consegue o que queria"], sim_mas: ["Sim, mas…", "Consegue, com um custo ou uma complicação"],
  nao: ["Não", "Falha"], nao_e: ["Não, e…", "Falha e ainda piora"],
};
const ZOOM: Record<string, [string, string]> = {
  panoramico: ["Panorâmico", "Resume tempo e cobre muito chão"], equilibrado: ["Equilibrado", "Mistura cena e resumo"], close: ["Close", "Quase tempo real, muito detalhe"],
};
const TEMP = ["", "Calmaria", "Morna", "Tensa", "Quente", "Clímax"];
/** Batidas: o formato antigo era uma lista de frases. */
const beats = (v: unknown): Batida[] => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? { acao: x } : (x as Batida))).filter((x) => x && x.acao !== undefined) : []);
const FIELDS: [string, string, "text" | "list" | "desfecho" | "beats"][] = [
  ["pov", "Ponto de vista", "text"], ["local", "Local", "text"], ["quando", "Quando", "text"], ["hora", "Hora do dia", "text"], ["clima", "Clima e luz", "text"],
  ["sentidos", "Sentidos (som, cheiro, toque, gosto)", "text"], ["tempo_desde_anterior", "Tempo desde a cena anterior", "text"],
  ["objetivo", "Objetivo", "text"], ["obstaculo", "Obstáculo", "text"], ["em_jogo", "O que está em jogo", "text"], ["virada", "Virada", "text"],
  ["desfecho", "Tipo de desfecho", "desfecho"], ["resultado", "Resultado", "text"],
  ["valor", "Valor que muda", "text"], ["valor_inicio", "Carga ao entrar", "text"], ["valor_fim", "Carga ao sair", "text"],
  ["saida", "Como cada um sai", "text"], ["gancho", "Gancho", "text"], ["batidas", "Batidas", "beats"],
  ["momento", "Momento da estrutura", "text"], ["subtrama", "Subtrama", "text"], ["tema", "Tema", "text"], ["pistas", "Pistas a plantar", "list"], ["pagamentos", "Promessas a pagar", "list"],
  ["revela", "O leitor descobre", "text"], ["nao_revelar", "NÃO revelar ainda", "text"],
  ["regras_mundo", "Regras do mundo", "text"], ["termos", "Termos do glossário", "text"], ["tratamento", "Títulos e tratamento", "text"],
  ["tipo_cena", "Tipo de cena (ex.: luta, medo)", "text"], ["registro_luta", "Registro da cena (conforme a diretriz do tipo)", "text"], ["palavras", "Palavras", "text"], ["ritmo", "Ritmo", "text"], ["proporcao", "Proporção", "text"], ["estilo", "Regras de estilo", "text"], ["limites", "Limites de conteúdo", "text"], ["ajustes", "Ajustes marcados", "list"],
];
const GROUPS: [string, string[]][] = [
  ["Onde e quando", ["pov", "local", "quando", "hora", "clima", "sentidos", "tempo_desde_anterior"]],
  ["Dramaturgia", ["objetivo", "obstaculo", "em_jogo", "virada", "desfecho", "resultado", "valor", "valor_inicio", "valor_fim", "saida", "gancho", "batidas"]],
  ["Função na trama", ["momento", "subtrama", "tema", "pistas", "pagamentos", "revela", "nao_revelar"]],
  ["Regras do mundo", ["regras_mundo", "termos", "tratamento"]],
  ["Forma", ["tipo_cena", "registro_luta", "palavras", "ritmo", "proporcao", "estilo", "limites", "ajustes"]],
];
const P_FIELDS: [keyof Present, string][] = [["fisico", "corpo"], ["emocional", "emoção"], ["quer", "quer"], ["esconde", "esconde"], ["sabe", "sabe"], ["nao_sabe", "não sabe"], ["itens", "itens"]];

const X_FIELDS: [keyof Saida, string][] = [["onde", "onde"], ["fisico", "corpo"], ["emocional", "emoção"], ["itens", "com ele/ela"], ["sabe", "agora sabe"]];
const ISSUE_T: Record<string, string> = { ferimento: "Ferimento", objeto: "Objeto", saber: "O que sabe", lugar: "Lugar" };

function SceneCard({ s, base, onAct, locked, issues = [] }: { s: Scene; base: string; onAct: (f: () => Promise<unknown>) => void; locked: boolean; issues?: CIssue[] }) {
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState(false);
  const [b, setB] = useState<Brief>(s.brief);
  const [title, setTitle] = useState(s.title);
  useEffect(() => { if (!edit) { setB(s.brief); setTitle(s.title); } }, [s, edit]);
  const label = Object.fromEntries(FIELDS.map(([k, l]) => [k, l]));
  const kind = Object.fromEntries(FIELDS.map(([k, , t]) => [k, t]));
  const val = (k: string) => { const v = b[k]; if (k === "valor") return b.valor || b.valor_inicio || b.valor_fim ? "x" : ""; if (kind[k] === "beats") return beats(v).length ? "x" : ""; return Array.isArray(v) ? (v as string[]).join("\n") : v == null ? "" : String(v); };
  const set = (k: string, v: string) => setB({ ...b, [k]: kind[k] === "list" ? v.split("\n").map((x) => x.trim()).filter(Boolean) : k === "palavras" ? Number(v) || 0 : v });
  const pres = (b.presentes ?? []) as Present[];
  const adj = (b.ajustes as string[] | undefined)?.length;
  const bts = beats(b.batidas);
  const outs = (b.estados_saida ?? []) as Saida[];
  const objs = (b.objetos ?? []) as Objeto[];
  const setOut = (i: number, patch: Partial<Saida>) => setB({ ...b, estados_saida: outs.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
  const setObj = (i: number, patch: Partial<Objeto>) => setB({ ...b, objetos: objs.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
  const setBeat = (i: number, patch: Partial<Batida>) => setB({ ...b, batidas: bts.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
  const desf = DESFECHO[String(b.desfecho ?? "")];
  const shift = b.valor || b.valor_inicio || b.valor_fim ? `${b.valor || "valor"}: ${b.valor_inicio || "?"} → ${b.valor_fim || "?"}` : "";
  const show = (k: string) => {
    if (kind[k] === "list") return <ul>{(b[k] as string[]).map((x, i) => <li key={i}>{x}</li>)}</ul>;
    if (k === "valor") return shift;
    if (kind[k] === "desfecho") return desf ? <span><b>{desf[0]}</b> <span className="muted">— {desf[1]}</span></span> : null;
    if (kind[k] === "beats") return <ol className="rt-beats">{bts.map((x, i) => <li key={i}>{x.acao}{x.subtexto && <div className="rt-sub"><i>subtexto:</i> {x.subtexto}</div>}{x.sentidos && <div className="rt-sens"><i>sentidos:</i> {x.sentidos}</div>}</li>)}</ol>;
    return val(k);
  };
  return (
    <div className={`rt-scene s-${s.status}${adj ? " adj" : ""}`}>
      <div className="rt-scene-head" onClick={() => setOpen(!open)}>
        {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        <span className="rt-num">{s.number}</span><b className="grow">{s.title}</b>
        {adj ? <span className="rt-badge s-adj">ajustes</span> : null}
        {desf && <span className={`rt-badge rt-desf d-${String(b.desfecho)}`} title={desf[1]}>{desf[0]}</span>}
        {shift && <span className="rt-shift" title="Valor que muda na cena">{shift}</span>}
        {issues.length > 0 && <span className="rt-badge rt-cissue" title={issues.map((i) => i.texto).join("\n")}><IconAlertTriangle size={11} /> {issues.length} continuidade</span>}
        <span className="muted rt-small">{pres.map((p) => p.nome).join(", ")}</span>
      </div>
      {open && !edit && (
        <div className="rt-brief">
          {pres.length > 0 && (
            <div className="rt-brief-g"><h5>Quem está em cena e como chega</h5>
              {pres.map((p, i) => <div key={i} className="rt-pres"><b>{p.nome}</b>{P_FIELDS.filter(([k]) => p[k]).map(([k, l]) => <span key={k}><i>{l}:</i> {p[k]}</span>)}</div>)}
            </div>
          )}
          {GROUPS.map(([g, keys]) => {
            const shown = keys.filter((k) => val(k) && !(shift && (k === "valor_inicio" || k === "valor_fim")));
            if (!shown.length) return null;
            return <div key={g} className="rt-brief-g"><h5>{g}</h5>{shown.map((k) => <div key={k} className="rt-field"><span>{label[k]}</span><div>{show(k)}</div></div>)}</div>;
          })}
          {(outs.length > 0 || objs.length > 0) && (
            <div className="rt-brief-g"><h5>Como cada um sai (continuidade)</h5>
              {outs.map((x, i) => <div key={i} className="rt-pres"><b>{x.nome}</b>{X_FIELDS.filter(([k]) => x[k]).map(([k, l]) => <span key={k}><i>{l}:</i> {x[k]}</span>)}</div>)}
              {objs.map((o, i) => <div key={`o${i}`} className="rt-pres"><b>◆ {o.objeto}</b>{o.com && <span><i>com:</i> {o.com}</span>}{o.onde && <span><i>onde:</i> {o.onde}</span>}</div>)}
            </div>
          )}
          {issues.length > 0 && <div className="rt-cissues">{issues.map((i, k) => <div key={k} className={`rt-ci g-${i.gravidade}`}><b>{ISSUE_T[i.tipo] ?? i.tipo}:</b> {i.texto}</div>)}</div>}
          {!locked && <div className="rt-row"><button onClick={() => setEdit(true)}><IconPencil size={13} /> Editar o roteiro desta cena</button>
            <button onClick={() => { if (window.confirm(`Apagar a cena "${s.title}" do roteiro?`)) onAct(() => api.del(`${base}/scenes/${s.id}`)); }}><IconTrash size={13} /></button></div>}
        </div>
      )}
      {open && edit && (
        <div className="rt-brief edit">
          <label className="rt-field-e"><span>Título</span><input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <div className="rt-brief-g"><h5>Quem está em cena</h5>
            {pres.map((p, i) => (
              <div key={i} className="rt-pres-e">
                <input value={p.nome} onChange={(e) => setB({ ...b, presentes: pres.map((x, k) => (k === i ? { ...x, nome: e.target.value } : x)) })} />
                {P_FIELDS.map(([k, l]) => <input key={k} placeholder={l} value={p[k] ?? ""} onChange={(e) => setB({ ...b, presentes: pres.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)) })} />)}
                <button onClick={() => setB({ ...b, presentes: pres.filter((_, k) => k !== i) })}><IconX size={12} /></button>
              </div>
            ))}
            <button onClick={() => setB({ ...b, presentes: [...pres, { nome: "" }] })}><IconPlus size={12} /> Personagem</button>
          </div>
          {GROUPS.map(([g, keys]) => (
            <div key={g} className="rt-brief-g"><h5>{g}</h5>
              {keys.map((k) => kind[k] === "desfecho" ? (
                <label key={k} className="rt-field-e"><span>{label[k]}</span>
                  <select value={String(b.desfecho ?? "")} onChange={(e) => setB({ ...b, desfecho: e.target.value })}>
                    <option value="">—</option>{Object.entries(DESFECHO).map(([v, [l, d]]) => <option key={v} value={v}>{l} — {d}</option>)}
                  </select></label>
              ) : kind[k] === "beats" ? (
                <div key={k} className="rt-field-e"><span>{label[k]} — o que acontece, o que fica por baixo, e um detalhe dos sentidos</span>
                  {bts.map((x, i) => (
                    <div key={i} className="rt-beat-e">
                      <span className="rt-num">{i + 1}</span>
                      <textarea rows={2} placeholder="O que acontece" value={x.acao} onChange={(e) => setBeat(i, { acao: e.target.value })} />
                      <textarea rows={2} placeholder="Subtexto (o que não é dito)" value={x.subtexto ?? ""} onChange={(e) => setBeat(i, { subtexto: e.target.value })} />
                      <textarea rows={2} placeholder="Sentidos (som, cheiro, toque…)" value={x.sentidos ?? ""} onChange={(e) => setBeat(i, { sentidos: e.target.value })} />
                      <div className="rt-beat-tools">
                        <button title="Subir" disabled={!i} onClick={() => { const a = [...bts]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; setB({ ...b, batidas: a }); }}><IconArrowUp size={12} /></button>
                        <button title="Tirar" onClick={() => setB({ ...b, batidas: bts.filter((_, j) => j !== i) })}><IconX size={12} /></button>
                      </div>
                    </div>
                  ))}
                  <button className="rt-add" onClick={() => setB({ ...b, batidas: [...bts, { acao: "" }] })}><IconPlus size={12} /> Batida</button>
                </div>
              ) : <label key={k} className="rt-field-e"><span>{label[k]}{kind[k] === "list" ? " (um por linha)" : ""}</span><textarea rows={kind[k] === "list" ? 3 : 2} value={val(k)} onChange={(e) => set(k, e.target.value)} /></label>)}
            </div>
          ))}
          <div className="rt-brief-g"><h5>Como cada um sai (continuidade)</h5>
            <p className="muted rt-small">A próxima cena em que cada um aparece deve começar daqui. A aba Continuidade aponta quando não começa.</p>
            {outs.map((x, i) => (
              <div key={i} className="rt-out-e">
                <input value={x.nome} placeholder="nome" onChange={(e) => setOut(i, { nome: e.target.value })} />
                {X_FIELDS.map(([k, l]) => <input key={k} placeholder={l} value={x[k] ?? ""} onChange={(e) => setOut(i, { [k]: e.target.value })} />)}
                <button onClick={() => setB({ ...b, estados_saida: outs.filter((_, j) => j !== i) })}><IconX size={12} /></button>
              </div>
            ))}
            <div className="rt-row">
              <button onClick={() => setB({ ...b, estados_saida: [...outs, { nome: "" }] })}><IconPlus size={12} /> Personagem</button>
              {pres.some((p) => p.nome.trim() && !outs.some((x) => x.nome.trim().toLowerCase() === p.nome.trim().toLowerCase())) && (
                <button title="Cria uma linha para cada personagem em cena, já com o que ele tinha ao entrar" onClick={() => setB({ ...b, estados_saida: [...outs, ...pres.filter((p) => p.nome.trim() && !outs.some((x) => x.nome.trim().toLowerCase() === p.nome.trim().toLowerCase())).map((p) => ({ nome: p.nome, fisico: p.fisico ?? "", emocional: p.emocional ?? "", itens: p.itens ?? "" }))] })}>Puxar quem está em cena</button>
              )}
            </div>
            <div className="rt-small" style={{ fontWeight: 600, marginTop: 6 }}>Objetos importantes</div>
            {objs.map((o, i) => (
              <div key={i} className="rt-obj-e">
                <input value={o.objeto} placeholder="objeto" onChange={(e) => setObj(i, { objeto: e.target.value })} />
                <input value={o.com ?? ""} placeholder="com quem" onChange={(e) => setObj(i, { com: e.target.value })} />
                <input value={o.onde ?? ""} placeholder="onde" onChange={(e) => setObj(i, { onde: e.target.value })} />
                <button onClick={() => setB({ ...b, objetos: objs.filter((_, j) => j !== i) })}><IconX size={12} /></button>
              </div>
            ))}
            <button className="rt-add" onClick={() => setB({ ...b, objetos: [...objs, { objeto: "" }] })}><IconPlus size={12} /> Objeto</button>
          </div>
          <div className="rt-row">
            <button className="primary" onClick={() => onAct(async () => { await api.put(`${base}/scenes/${s.id}`, { title, brief: { ...b, presentes: pres.filter((p) => p.nome.trim()), batidas: bts.filter((x) => x.acao.trim()), estados_saida: outs.filter((x) => x.nome.trim()), objetos: objs.filter((x) => x.objeto.trim()) } }); setEdit(false); })}><IconCheck size={13} /> Salvar</button>
            <button onClick={() => setEdit(false)}>Cancelar</button>
          </div>
        </div>
      )}
    </div>
  );
}

function ChapterRow({ c, o, base, busy, onAct, onJob, onWrite, projectId }: { c: Chapter; o: Outline; base: string; busy: boolean; onAct: (f: () => Promise<unknown>) => void; onJob: (k: string, x?: Record<string, unknown>) => void; onWrite: (id: string) => void; projectId: string }) {
  const focus = Number(new URLSearchParams(window.location.search).get("cap")) === c.number;
  const [open, setOpen] = useState(focus);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (focus) ref.current?.scrollIntoView({ block: "start" }); }, [focus]);
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState(c);
  useEffect(() => { if (!edit) setF(c); }, [c, edit]);
  const written = !!c.node_id;
  const scenesOk = c.scenes.length > 0 && c.scenes.every((s) => s.status === "decidido");
  const inProgress = c.job_id && !written && c.job_status && !["discarded", "failed"].includes(c.job_status);
  return (
    <div ref={ref} className={`rt-ch s-${c.status}${written ? " written" : ""}${focus ? " focus" : ""}`}>
      <div className="rt-ch-head" onClick={() => setOpen(!open)}>
        {open ? <IconChevronDown size={15} /> : <IconChevronRight size={15} />}
        <span className="rt-num big">{c.number}</span>
        <div className="grow">
          <b>{c.title}</b> <span className="muted rt-small">{[c.pov && `POV ${c.pov}`, c.beat, c.story_date].filter(Boolean).join(" · ")}</span>
          <FormLine c={c} />
          <div className="rt-ch-sum">{c.summary}</div>
        </div>
        <div className="rt-ch-tags">
          {written ? <span className="rt-badge s-written">Escrito</span> : <Badge status={c.status} />}
          {c.scenes.length > 0 && <span className={`rt-badge ${scenesOk ? "s-decidido" : "s-proposta"}`}>{c.scenes.length} cenas{scenesOk ? " ✓" : ""}</span>}
          {c.notes && <span className="rt-badge s-adj">ajustes</span>}
        </div>
      </div>
      {open && (
        <div className="rt-ch-body">
          {edit ? (
            <div className="rt-ch-edit">
              <label className="rt-field-e"><span>Título</span><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
              <div className="rt-grid3">
                <label className="rt-field-e"><span>Ponto de vista</span><input value={f.pov} onChange={(e) => setF({ ...f, pov: e.target.value })} /></label>
                <label className="rt-field-e"><span>Momento</span><input value={f.beat} onChange={(e) => setF({ ...f, beat: e.target.value })} /></label>
                <label className="rt-field-e"><span>Quando</span><input value={f.story_date} onChange={(e) => setF({ ...f, story_date: e.target.value })} /></label>
              </div>
              <div className="rt-grid3">
                <label className="rt-field-e"><span>Tamanho (palavras)</span><input type="number" min={300} max={12000} step={100} value={f.target_words ?? ""} onChange={(e) => setF({ ...f, target_words: e.target.value ? Number(e.target.value) : null })} /></label>
                <label className="rt-field-e"><span>Zoom</span>
                  <select value={f.zoom ?? ""} onChange={(e) => setF({ ...f, zoom: e.target.value })}><option value="">—</option>{Object.entries(ZOOM).map(([v, [l, d]]) => <option key={v} value={v}>{l} — {d}</option>)}</select></label>
                <div className="rt-field-e"><span>Temperatura</span>
                  <div className="rt-temp-pick" role="radiogroup" aria-label="Temperatura">
                    {[1, 2, 3, 4, 5].map((t) => <button key={t} type="button" role="radio" aria-checked={f.tension === t} className={`t-${t}${f.tension === t ? " on" : ""}`} title={TEMP[t]} onClick={() => setF({ ...f, tension: f.tension === t ? null : t })}>{t}</button>)}
                    <span className="muted rt-small">{f.tension ? TEMP[f.tension] : "não definida"}</span>
                  </div></div>
              </div>
              <label className="rt-field-e"><span>O que acontece</span><textarea rows={3} value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} /></label>
              <label className="rt-field-e"><span>O que muda no fim</span><textarea rows={2} value={f.change_end} onChange={(e) => setF({ ...f, change_end: e.target.value })} /></label>
              <label className="rt-field-e"><span>Ajustes e notas</span><textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
              <div className="rt-row">
                <button className="primary" onClick={() => onAct(async () => { await api.put(`${base}/chapters/${c.id}`, { title: f.title, pov: f.pov, beat: f.beat, story_date: f.story_date, summary: f.summary, change_end: f.change_end, notes: f.notes, target_words: f.target_words ? Math.max(300, Math.min(12000, Math.round(f.target_words))) : null, zoom: f.zoom ?? "", tension: f.tension ?? null }); setEdit(false); })}><IconCheck size={13} /> Salvar</button>
                <button onClick={() => setEdit(false)}>Cancelar</button>
              </div>
            </div>
          ) : (
            <>
              {c.change_end && <div className="rt-field"><span>Muda no fim</span><div>{c.change_end}</div></div>}
              {c.notes && <div className="rt-field adj"><span>Ajustes</span><div className="pre">{c.notes}</div></div>}
              {!written && (
                <div className="rt-row">
                  <button onClick={() => setEdit(true)}><IconPencil size={13} /> Editar</button>
                  {c.status === "proposta"
                    ? <button className="primary" onClick={() => onAct(() => api.post(`${base}/chapters/${c.id}/status`, { status: "decidido" }))}><IconCheck size={13} /> Aprovar capítulo</button>
                    : <button onClick={() => onAct(() => api.post(`${base}/chapters/${c.id}/status`, { status: "proposta" }))}><IconArrowBackUp size={13} /> Voltar para proposta</button>}
                  <button title="Subir" onClick={() => onAct(() => api.post(`${base}/chapters/${c.id}/move`, { dir: "up" }))} disabled={c.number === 1}><IconArrowUp size={13} /></button>
                  <button title="Descer" onClick={() => onAct(() => api.post(`${base}/chapters/${c.id}/move`, { dir: "down" }))} disabled={c.number === o.chapters.length}><IconArrowDown size={13} /></button>
                  <button title="Apagar" onClick={() => { if (window.confirm(`Apagar o capítulo ${c.number} ("${c.title}") e o roteiro das cenas dele? Não dá para desfazer.`)) onAct(() => api.del(`${base}/chapters/${c.id}`)); }}><IconTrash size={13} /></button>
                </div>
              )}
            </>
          )}
          <div className="rt-scenes">
            <div className="rt-row">
              <h4 className="grow">Roteiro das cenas</h4>
              {!written && !scenesOk && <button disabled={busy} onClick={() => onJob("cenas", { capitulos: [c.number] })}><IconWand size={13} /> {c.scenes.length ? "Refazer o roteiro" : "Roteirizar as cenas"}</button>}
              {!written && c.scenes.length > 0 && !scenesOk && <button className="primary" onClick={() => onAct(() => api.post(`${base}/chapters/${c.id}/scenes/status`, { status: "decidido" }))}><IconCheck size={13} /> Aprovar o roteiro</button>}
              {!written && scenesOk && <button onClick={() => onAct(() => api.post(`${base}/chapters/${c.id}/scenes/status`, { status: "proposta" }))}><IconArrowBackUp size={13} /> Reabrir o roteiro</button>}
            </div>
            {!c.scenes.length && <p className="muted rt-small">Ainda sem roteiro. O Arquiteto monta 2 a 5 cenas com tudo o que o Escritor precisa: quem está em cena e como chega, o que cada um sabe, o que não pode ser revelado, regras do mundo, tratamento e forma.</p>}
            {c.scenes.map((s) => <SceneCard key={s.id} s={s} base={base} onAct={onAct} locked={written} issues={o.continuity?.issues.filter((i) => i.sceneId === s.id)} />)}
          </div>
          <div className="rt-row rt-write">
            {written ? <Link className="nc-btn-link" to={`/worlds/${projectId}/manuscrito/${c.node_id}`}><IconBook2 size={14} /> Abrir no Manuscrito</Link>
              : inProgress ? <Link className="nc-btn-link" to={`/worlds/${projectId}/manuscrito/novo-capitulo/${c.job_id}`}><IconLoader2 size={14} /> Ver o capítulo em andamento</Link>
              : <button className="primary" disabled={!scenesOk || busy} title={scenesOk ? "Abre o Próximo capítulo com o plano tirado deste roteiro" : "Aprove o roteiro das cenas primeiro"} onClick={() => onWrite(c.id)}><IconBook2 size={15} /> Escrever este capítulo</button>}
          </div>
        </div>
      )}
    </div>
  );
}

function FormLine({ c }: { c: Chapter }) {
  if (!c.target_words && !c.zoom && !c.tension) return null;
  return (
    <div className="rt-chform">
      {c.tension ? <span className={`rt-temp t-${c.tension}`} title={`Temperatura ${c.tension}/5`}>{[1, 2, 3, 4, 5].map((t) => <i key={t} className={t <= c.tension! ? "on" : ""} />)} {TEMP[c.tension]}</span> : null}
      {c.zoom && ZOOM[c.zoom] ? <span title={ZOOM[c.zoom][1]}>{ZOOM[c.zoom][0]}</span> : null}
      {c.target_words ? <span>~{c.target_words.toLocaleString("pt-BR")} palavras</span> : null}
    </div>
  );
}

/** A temperatura dos capítulos em sequência: mostra se o livro alterna picos e respiros. */
function TempCurve({ chapters }: { chapters: Chapter[] }) {
  const W = 720, H = 70, pad = 10, n = chapters.length;
  const x = (i: number) => pad + (n === 1 ? 0.5 : i / (n - 1)) * (W - pad * 2);
  const y = (t: number) => H - pad - ((t - 1) / 4) * (H - pad * 2);
  const pts = chapters.map((c, i) => (c.tension ? [x(i), y(c.tension), c] as const : null)).filter(Boolean) as (readonly [number, number, Chapter])[];
  const flat = chapters.some((_, i) => i >= 4 && [0, 1, 2, 3, 4].every((k) => chapters[i - k].tension && chapters[i - k].tension === chapters[i].tension));
  return (
    <div className="rt-tempcurve">
      <div className="rt-row"><b className="rt-small">Temperatura dos capítulos</b><span className="muted rt-small grow">1 calmaria · 5 clímax</span>
        {flat && <span className="rt-badge s-adj">5 capítulos seguidos na mesma temperatura</span>}</div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Curva de temperatura dos capítulos">
        {[1, 3, 5].map((t) => <line key={t} x1={pad} x2={W - pad} y1={y(t)} y2={y(t)} className="rt-tc-grid" />)}
        <path d={pts.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`).join(" ")} className="rt-curve-line" />
        {pts.map(([px, py, c]) => <circle key={c.id} cx={px} cy={py} r={4} className={`rt-tc-dot t-${c.tension}`}><title>{`Cap. ${c.number} — ${c.title}: ${TEMP[c.tension!]}`}</title></circle>)}
      </svg>
    </div>
  );
}

function ChaptersTab({ o, busy, checks, onJob, onAct, base, onWrite, projectId }: { o: Outline; busy: boolean; checks: any[]; onJob: (k: string, x?: Record<string, unknown>) => void; onAct: (f: () => Promise<unknown>) => void; base: string; onWrite: (id: string) => void; projectId: string }) {
  const total = Number(String(o.arc?.notes ?? "").match(/capitulos_total=(\d+)/)?.[1]) || 20;
  const [n, setN] = useState(total);
  const [ask, setAsk] = useState("");
  const arcOk = o.arc?.status === "decidido";
  const allOk = o.chapters.length > 0 && o.chapters.every((c) => c.status === "decidido");
  const anyLocked = o.chapters.some((c) => c.status === "decidido" || c.node_id);
  return (
    <div className="rt-body">
      {!arcOk && <div className="fq-warn rt-warn"><IconAlertTriangle size={14} /> Aprove o arco antes: a lista de capítulos é construída em cima dele.</div>}
      {(!o.chapters.length || !anyLocked) && (
        <div className="rt-row">
          <label className="rt-small">Capítulos <input type="number" min={3} max={120} value={n} onChange={(e) => setN(Number(e.target.value))} style={{ width: 70 }} /></label>
          <input className="grow" value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Pedido ao Arquiteto (opcional)" maxLength={2000} />
          <button className="primary" disabled={busy || !arcOk} onClick={() => onJob("capitulos", { quantidade: n, instrucao: ask.trim() || undefined })}><IconWand size={15} /> {o.chapters.length ? "Refazer a lista" : "Pedir a lista de capítulos"}</button>
        </div>
      )}
      <Checks list={checks} />
      {o.chapters.length > 0 && (
        <div className="rt-row">
          <span className="muted rt-small grow">{o.chapters.filter((c) => c.status === "decidido").length} de {o.chapters.length} aprovados · {o.chapters.filter((c) => c.scenes.length).length} com roteiro · {o.chapters.filter((c) => c.node_id).length} escritos</span>
          <button onClick={() => onAct(() => api.post(`${base}/chapters`, {}))}><IconPlus size={13} /> Capítulo</button>
          {!allOk && <button className="primary" onClick={() => { if (window.confirm(`Aprovar os ${o.chapters.length} capítulos como estão? Você pode voltar qualquer um para proposta depois.`)) onAct(() => api.post(`${base}/chapters/approve-all`, {})); }}><IconCheck size={13} /> Aprovar a lista</button>}
          {allOk && <button disabled={busy} onClick={() => onJob("cenas", {})} title="Roteiriza os próximos 3 capítulos sem roteiro"><IconWand size={13} /> Roteirizar os próximos 3</button>}
        </div>
      )}
      {o.chapters.some((c) => c.tension) && <TempCurve chapters={o.chapters} />}
      <div className="rt-chs">{o.chapters.map((c) => <ChapterRow key={c.id} c={c} o={o} base={base} busy={busy} onAct={onAct} onJob={onJob} onWrite={onWrite} projectId={projectId} />)}</div>
    </div>
  );
}

// ───────────── Continuidade ─────────────
const S_FIELDS: [keyof State, string][] = [["location", "Onde"], ["physical", "Corpo"], ["emotional", "Emoção"], ["power", "Poder"], ["items", "Itens"], ["knows", "Sabe"]];
const SOURCE: Record<string, string> = { roteiro: "planejado", arquivista: "do texto aprovado", autor: "você" };
/** Continuidade cena a cena: os furos que a checagem achou e a linha de cada personagem pelo roteiro. */
function SceneContinuity({ c }: { c: Continuity }) {
  const names = useMemo(() => {
    const m = new Map<string, { nome: string; n: number }>();
    for (const st of c.steps) for (const ch of st.chars) { const k = ch.nome.trim().toLowerCase(); const v = m.get(k) ?? { nome: ch.nome, n: 0 }; v.n++; m.set(k, v); }
    return [...m.values()].sort((a, b) => b.n - a.n);
  }, [c.steps]);
  const [who, setWho] = useState(names[0]?.nome ?? "");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [all, setAll] = useState(false);
  const k = who.trim().toLowerCase();
  const rows = c.steps.map((st) => ({ st, ch: st.chars.find((x) => x.nome.trim().toLowerCase() === k), iss: c.issues.filter((i) => i.sceneId === st.sceneId && (i.nome ?? "").trim().toLowerCase() === k) }))
    .filter((r) => r.ch && (!onlyIssues || r.iss.length));
  const short = (p?: { onde?: string; fisico?: string; emocional?: string; itens?: string; sabe?: string; nao_sabe?: string }) =>
    p ? [p.onde, p.fisico, p.emocional, p.itens && `leva ${p.itens}`, p.sabe && `sabe ${p.sabe}`].filter(Boolean).join(" · ") : "";
  const go = (cap: number) => { const u = new URL(window.location.href); u.searchParams.set("aba", "capitulos"); u.searchParams.set("cap", String(cap)); window.location.href = u.toString(); };
  return (
    <div className="rt-cont">
      <div className="rt-row"><h3 className="grow rt-h3">Cena a cena</h3>
        <span className="muted rt-small">{c.filled} de {c.total} entradas com estado de saída</span></div>
      {c.issues.length === 0
        ? <p className="rt-ok rt-small"><IconCheck size={13} /> Nenhum furo encontrado entre as cenas roteirizadas{c.filled < c.total ? " (preencha os estados de saída para a checagem ficar completa)" : ""}.</p>
        : <div className="rt-cissues">{(all ? c.issues : c.issues.slice(0, 6)).map((i, n) => (
            <button key={n} className={`rt-ci g-${i.gravidade}`} onClick={() => go(i.cap)} title="Abrir o capítulo"><b>Cap. {i.cap} · cena {i.cena} — {ISSUE_T[i.tipo] ?? i.tipo}:</b> {i.texto}</button>
          ))}
          {c.issues.length > 6 && <button className="rt-add" onClick={() => setAll(!all)}>{all ? "Mostrar menos" : `Ver todos os ${c.issues.length} furos`}</button>}</div>}
      {names.length > 0 && (
        <>
          <div className="rt-row">
            <label className="rt-inl">Seguir <select value={who} onChange={(e) => setWho(e.target.value)}>{names.map((n) => <option key={n.nome} value={n.nome}>{n.nome} ({n.n} cenas)</option>)}</select></label>
            <label className="rt-inl"><input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> só cenas com furo</label>
          </div>
          <ol className="rt-line">
            {rows.map(({ st, ch, iss }) => (
              <li key={st.sceneId} className={iss.length ? "bad" : ""}>
                <div className="rt-line-h"><b>Cap. {st.cap} · cena {st.cena}</b> <span className="muted">{st.titulo}{st.local ? ` — ${st.local}` : ""}</span>{st.written && <span className="rt-badge s-written">escrito</span>}</div>
                <div className="rt-line-io"><span className="rt-io">entra</span> {short(ch!.entra) || <i className="muted">—</i>}</div>
                <div className="rt-line-io"><span className="rt-io out">sai</span> {short(ch!.sai) || <i className="muted">sem estado de saída</i>}</div>
                {iss.map((i, n) => <div key={n} className={`rt-ci g-${i.gravidade}`}>{i.texto}</div>)}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

function StatesTab({ o, onAct, base }: { o: Outline; onAct: (f: () => Promise<unknown>) => void; base: string }) {
  const byName = useMemo(() => { const m = new Map<string, State[]>(); for (const s of o.states) { const k = s.name; if (!m.has(k)) m.set(k, []); m.get(k)!.push(s); } return [...m.entries()]; }, [o.states]);
  const [form, setForm] = useState<Partial<State> | null>(null);
  return (
    <div className="rt-body">
      {o.continuity && o.continuity.steps.length > 0 && <SceneContinuity c={o.continuity} />}
      <h3 className="rt-h3">Fim de cada capítulo</h3>
      <p className="muted">Como cada personagem termina cada capítulo: o Arquiteto planeja ao roteirizar, o Arquivista confirma pelo texto aprovado, e você corrige. O Escritor recebe o estado de entrada de cada cena.</p>
      <div className="rt-row"><span className="grow" /><button onClick={() => setForm({ name: "", chapter_number: 0 })}><IconPlus size={13} /> Registrar estado</button></div>
      {form && <StateForm v={form} onCancel={() => setForm(null)} onSave={(v) => onAct(async () => { await api.put(`${base}/states`, v); setForm(null); })} />}
      {!byName.length && <p className="muted rt-small">Nenhum estado ainda. Ele aparece quando o Arquiteto roteiriza as cenas ou quando você aplica a proposta do Arquivista depois de aprovar um capítulo.</p>}
      {byName.map(([name, list]) => (
        <div key={name} className="rt-state-card">
          <h4>{name}</h4>
          <table className="rt-table">
            <thead><tr><th>Cap.</th>{S_FIELDS.map(([, l]) => <th key={l}>{l}</th>)}<th>Origem</th><th /></tr></thead>
            <tbody>{list.map((s) => (
              <tr key={s.id}><td>{s.chapter_number === 0 ? "início" : s.chapter_number}</td>{S_FIELDS.map(([k]) => <td key={k}>{String(s[k] ?? "")}</td>)}
                <td><span className={`rt-src src-${s.source}`}>{SOURCE[s.source] ?? s.source}</span></td>
                <td className="rt-nowrap"><button onClick={() => setForm(s)}><IconPencil size={12} /></button><button onClick={() => onAct(() => api.del(`${base}/states/${s.id}`))}><IconTrash size={12} /></button></td></tr>
            ))}</tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
function StateForm({ v, onSave, onCancel }: { v: Partial<State>; onSave: (v: Partial<State>) => void; onCancel: () => void }) {
  const [f, setF] = useState<Partial<State>>(v);
  return (
    <div className="rt-chform">
      <div className="rt-grid3">
        <label className="rt-field-e"><span>Personagem</span><input value={f.name ?? ""} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="rt-field-e"><span>Fim do capítulo (0 = início)</span><input type="number" min={0} value={f.chapter_number ?? 0} onChange={(e) => setF({ ...f, chapter_number: Number(e.target.value) })} /></label>
      </div>
      <div className="rt-grid3">{S_FIELDS.map(([k, l]) => <label key={k} className="rt-field-e"><span>{l}</span><input value={String(f[k] ?? "")} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>)}</div>
      <div className="rt-row"><button className="primary" disabled={!f.name?.trim()} onClick={() => onSave({ name: f.name, chapter_number: f.chapter_number ?? 0, location: f.location ?? "", physical: f.physical ?? "", emotional: f.emotional ?? "", power: f.power ?? "", items: f.items ?? "", knows: f.knows ?? "" })}><IconCheck size={13} /> Salvar</button><button onClick={onCancel}>Cancelar</button></div>
    </div>
  );
}

// ───────────── Segredos e promessas ─────────────
function SecretsTab({ o, onAct, base }: { o: Outline; onAct: (f: () => Promise<unknown>) => void; base: string }) {
  const [sf, setSf] = useState<Partial<Secret> | null>(null);
  const [pf, setPf] = useState<Partial<Promise_> | null>(null);
  const lastWritten = Math.max(0, ...o.chapters.filter((c) => c.node_id).map((c) => c.number));
  return (
    <div className="rt-body">
      <section className="rt-sec">
        <div className="rt-row"><h3 className="grow">Segredos — quem sabe o quê, e quando o leitor descobre</h3><button onClick={() => setSf({ title: "", truth: "", known_by: [], reader_learns: null, status: "oculto" })}><IconPlus size={13} /> Segredo</button></div>
        {sf && <SecretForm v={sf} onCancel={() => setSf(null)} onSave={(v) => onAct(async () => { await (sf.id ? api.put(`${base}/secrets/${sf.id}`, v) : api.post(`${base}/secrets`, v)); setSf(null); })} />}
        {!o.secrets.length && <p className="muted rt-small">Nenhum segredo cadastrado. O Arquiteto propõe os segredos junto com a lista de capítulos.</p>}
        {o.secrets.map((s) => (
          <div key={s.id} className={`rt-secret s-${s.status}`}>
            <div className="rt-row"><b className="grow">{s.title}</b>{!s.reader_learns && <span className="rt-badge s-adj">sem capítulo de revelação</span>}<span className="rt-badge">{s.status === "revelado" ? "revelado ao leitor" : `leitor descobre: ${s.reader_learns ? `cap. ${s.reader_learns}` : "?"}`}</span>
              <button onClick={() => setSf(s)}><IconPencil size={12} /></button><button onClick={() => { if (window.confirm(`Apagar o segredo "${s.title}"?`)) onAct(() => api.del(`${base}/secrets/${s.id}`)); }}><IconTrash size={12} /></button></div>
            <div>{s.truth}</div>
            <div className="rt-knows">Sabem: {s.known_by.length ? s.known_by.map((k) => <span key={k.nome} className="rt-chip">{k.nome} <small>desde {k.desde ? `o cap. ${k.desde}` : "o início"}</small></span>) : <span className="muted">ninguém além de você</span>}</div>
          </div>
        ))}
      </section>
      <section className="rt-sec">
        <div className="rt-row"><h3 className="grow">Promessas e pagamentos</h3><button onClick={() => setPf({ title: "", kind: "pista", planted_chapter: null, payoff_chapter: null, status: "aberta", notes: "" })}><IconPlus size={13} /> Promessa</button></div>
        {pf && <PromiseForm v={pf} onCancel={() => setPf(null)} onSave={(v) => onAct(async () => { await (pf.id ? api.put(`${base}/promises/${pf.id}`, v) : api.post(`${base}/promises`, v)); setPf(null); })} />}
        {!o.promises.length && <p className="muted rt-small">Nenhuma promessa cadastrada. Toda pista plantada, mistério aberto ou "arma na parede" vira um item aqui, com onde é plantado e onde é pago.</p>}
        {o.promises.length > 0 && (
          <table className="rt-table">
            <thead><tr><th>Promessa</th><th>Tipo</th><th>Plantada</th><th>Paga</th><th>Situação</th><th /></tr></thead>
            <tbody>{o.promises.map((p) => {
              const late = p.status === "aberta" && ((p.payoff_chapter && p.payoff_chapter <= lastWritten) || !p.payoff_chapter);
              return (
                <tr key={p.id} className={late ? "late" : ""}><td>{p.title}{p.notes && <div className="muted rt-small">{p.notes}</div>}</td><td>{p.kind}</td><td>{p.planted_chapter ?? "?"}</td><td>{p.payoff_chapter ?? "?"}</td>
                  <td>{p.status}{late && <span className="rt-badge s-adj">{p.payoff_chapter ? "passou do capítulo" : "sem pagamento"}</span>}</td>
                  <td className="rt-nowrap"><button onClick={() => setPf(p)}><IconPencil size={12} /></button><button onClick={() => { if (window.confirm(`Apagar a promessa "${p.title}"?`)) onAct(() => api.del(`${base}/promises/${p.id}`)); }}><IconTrash size={12} /></button></td></tr>
              );
            })}</tbody>
          </table>
        )}
      </section>
    </div>
  );
}
function SecretForm({ v, onSave, onCancel }: { v: Partial<Secret>; onSave: (v: unknown) => void; onCancel: () => void }) {
  const [f, setF] = useState<Partial<Secret>>(v);
  const [kb, setKb] = useState((v.known_by ?? []).map((k) => `${k.nome}: ${k.desde}`).join("\n"));
  return (
    <div className="rt-chform">
      <label className="rt-field-e"><span>Segredo</span><input value={f.title ?? ""} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      <label className="rt-field-e"><span>A verdade</span><textarea rows={2} value={f.truth ?? ""} onChange={(e) => setF({ ...f, truth: e.target.value })} /></label>
      <div className="rt-grid3">
        <label className="rt-field-e"><span>Quem sabe (um por linha: "Nome: capítulo")</span><textarea rows={3} value={kb} onChange={(e) => setKb(e.target.value)} /></label>
        <label className="rt-field-e"><span>O leitor descobre no capítulo</span><input type="number" min={1} value={f.reader_learns ?? ""} onChange={(e) => setF({ ...f, reader_learns: e.target.value ? Number(e.target.value) : null })} /></label>
        <label className="rt-field-e"><span>Situação</span><select value={f.status ?? "oculto"} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="oculto">oculto</option><option value="revelado">revelado ao leitor</option></select></label>
      </div>
      <div className="rt-row"><button className="primary" disabled={!f.title?.trim()} onClick={() => onSave({ title: f.title, truth: f.truth ?? "", reader_learns: f.reader_learns ?? null, status: f.status ?? "oculto",
        known_by: kb.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [n, d] = l.split(/:(?=[^:]*$)/); return { nome: n.trim(), desde: Number(d) || 0 }; }) })}><IconCheck size={13} /> Salvar</button><button onClick={onCancel}>Cancelar</button></div>
    </div>
  );
}
function PromiseForm({ v, onSave, onCancel }: { v: Partial<Promise_>; onSave: (v: unknown) => void; onCancel: () => void }) {
  const [f, setF] = useState<Partial<Promise_>>(v);
  const num = (s: string) => (s ? Number(s) : null);
  return (
    <div className="rt-chform">
      <label className="rt-field-e"><span>Promessa</span><input value={f.title ?? ""} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      <div className="rt-grid3">
        <label className="rt-field-e"><span>Tipo</span><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{["pista", "misterio", "promessa", "objeto"].map((k) => <option key={k}>{k}</option>)}</select></label>
        <label className="rt-field-e"><span>Plantada no cap.</span><input type="number" min={1} value={f.planted_chapter ?? ""} onChange={(e) => setF({ ...f, planted_chapter: num(e.target.value) })} /></label>
        <label className="rt-field-e"><span>Paga no cap.</span><input type="number" min={1} value={f.payoff_chapter ?? ""} onChange={(e) => setF({ ...f, payoff_chapter: num(e.target.value) })} /></label>
        <label className="rt-field-e"><span>Situação</span><select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{["aberta", "paga", "abandonada"].map((k) => <option key={k}>{k}</option>)}</select></label>
      </div>
      <label className="rt-field-e"><span>Notas</span><input value={f.notes ?? ""} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      <div className="rt-row"><button className="primary" disabled={!f.title?.trim()} onClick={() => onSave({ title: f.title, kind: f.kind ?? "pista", planted_chapter: f.planted_chapter ?? null, payoff_chapter: f.payoff_chapter ?? null, status: f.status ?? "aberta", notes: f.notes ?? "" })}><IconCheck size={13} /> Salvar</button><button onClick={onCancel}>Cancelar</button></div>
    </div>
  );
}

// ───────────── Elenco sugerido ─────────────
function CastingTab({ o, busy, onJob, onAct, base }: { o: Outline; busy: boolean; onJob: (k: string, x?: Record<string, unknown>) => void; onAct: (f: () => Promise<unknown>) => void; base: string }) {
  const [focus, setFocus] = useState("");
  const jobs = o.jobs.filter((j) => j.kind === "elenco" && j.status === "done");
  return (
    <div className="rt-body">
      <p className="muted">O Diretor de elenco procura buracos (uma função sem ninguém, o protagonista sem com quem conversar, o antagonista sem rosto no dia a dia, uma cultura sem representante) e sugere personagens já completos, dizendo onde cada um aparece. Ao aceitar, a ficha e as decisões vão para a bíblia e as cenas afetadas ficam marcadas para você aprovar de novo.</p>
      <div className="rt-row">
        <input className="grow" value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="Algo específico? (opcional) ex.: alguém do lado do antagonista" maxLength={2000} />
        <button className="primary" disabled={busy} onClick={() => onJob("elenco", { foco: focus.trim() || undefined })}><IconUsers size={15} /> Pedir sugestões de elenco</button>
      </div>
      {!o.chapters.length && <div className="fq-warn rt-warn"><IconAlertTriangle size={14} /> As sugestões ficam melhores com a lista de capítulos pronta: o Diretor diz em que capítulo e cena cada um aparece.</div>}
      {jobs.map((j) => {
        const cands = (j.result?.candidatos ?? []) as any[];
        const groups = [...new Set(cands.map((c) => c.lacuna))];
        return (
          <div key={j.id} className="rt-cast-job">
            <div className="muted rt-small">{new Date(j.created_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}{j.input?.foco ? ` · pedido: ${j.input.foco}` : ""}</div>
            {groups.map((g) => (
              <div key={String(g)} className="rt-gap">
                <h4>Buraco: {String(g)}</h4>
                <div className="rt-cands">
                  {cands.map((c, i) => c.lacuna !== g ? null : (
                    <div key={i} className={`rt-cand st-${c.estado}`}>
                      <div className="rt-row"><b className="grow">{c.nome}</b><span className="rt-badge">{c.funcao}</span>{c.estado !== "pendente" && <span className={`rt-badge ${c.estado === "aceito" ? "s-decidido" : ""}`}>{c.estado}</span>}</div>
                      <div className="rt-small muted">{c.porque}</div>
                      <p>{c.resumo}</p>
                      <dl>
                        {c.aparencia && <><dt>Aparência</dt><dd>{c.aparencia}</dd></>}
                        {c.voz && <><dt>Voz</dt><dd>{c.voz}{(c.falas ?? []).map((f: string, k: number) => <div key={k} className="rt-fala">— {f}</div>)}</dd></>}
                        {c.desejo && <><dt>Quer</dt><dd>{c.desejo}</dd></>}
                        {c.medo && <><dt>Medo</dt><dd>{c.medo}</dd></>}
                        {c.segredo && <><dt>Segredo</dt><dd>{c.segredo}</dd></>}
                        {(c.poder || c.luta) && <><dt>Poder e luta</dt><dd>{[c.poder, c.luta].filter(Boolean).join(" · ")}</dd></>}
                        {c.arco && <><dt>Arco</dt><dd>{c.arco}</dd></>}
                        {c.morte && <><dt>Morte</dt><dd>{c.morte}</dd></>}
                        {(c.relacoes ?? []).length > 0 && <><dt>Relações</dt><dd>{c.relacoes.map((r: any, k: number) => <div key={k}>{r.tipo} {r.com}{r.descricao ? ` — ${r.descricao}` : ""}</div>)}</dd></>}
                      </dl>
                      {(c.aparicoes ?? []).length > 0 && <div className="rt-apps"><b>Onde aparece</b>{c.aparicoes.map((a: any, k: number) => <div key={k}>Cap. {a.capitulo}{a.cena ? `, cena ${a.cena}` : ""}: {a.papel}</div>)}</div>}
                      {(c.mudancas ?? []).length > 0 && <div className="rt-apps adj"><b>O que muda no esqueleto</b>{c.mudancas.map((m: any, k: number) => <div key={k}>Cap. {m.capitulo}{m.cena ? `, cena ${m.cena}` : ""}: {m.mudanca}</div>)}</div>}
                      {c.estado === "aceito" && c.marcado?.length > 0 && <div className="rt-small muted">Marcado em: {c.marcado.join("; ")}</div>}
                      {c.estado === "pendente" && (
                        <div className="rt-row">
                          <button className="primary" onClick={() => { if (window.confirm(`Aceitar ${c.nome}? A ficha e as decisões dele vão para a bíblia, e ${(c.aparicoes ?? []).length + (c.mudancas ?? []).length} pontos do esqueleto ficam marcados para você aprovar de novo.`)) onAct(() => api.post(`${base}/jobs/${j.id}/candidates/${i}`, { action: "aceitar" })); }}><IconCheck size={13} /> Aceitar</button>
                          <button onClick={() => onAct(() => api.post(`${base}/jobs/${j.id}/candidates/${i}`, { action: "dispensar" }))}><IconX size={13} /> Dispensar</button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

// ───────────── Mudanças (propagação) ─────────────
function ChangesTab({ projectId }: { projectId: string }) {
  const [list, setList] = useState<{ id: string; title: string; before: string; after: string; created_at: string }[] | null>(null);
  useEffect(() => { api.get<{ impacts: typeof list }>(`/projects/${projectId}/impacts`).then((r) => setList(r.impacts)).catch(() => setList([])); }, [projectId]);
  return (
    <div className="rt-body">
      <p className="muted">Quando você muda uma decisão da bíblia (na conversa ou no painel), o Guardião procura o que usava a versão antiga (cenas roteirizadas, capítulos planejados, capítulos escritos e fichas) e propõe a correção de cada um. Nos capítulos já escritos, a correção vai para a Sala de Revisão como um comentário, para você aplicar no editor.</p>
      {list === null && <p className="muted"><IconLoader2 size={14} className="spin" /> Carregando…</p>}
      {list && !list.length && <p className="muted rt-small">Nenhuma mudança ainda.</p>}
      {list?.map((c) => (
        <div key={c.id} className="rt-change">
          <div className="muted rt-small">{new Date(c.created_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} · antes: <s>{c.before.slice(0, 140)}</s> → {c.after.slice(0, 140)}</div>
          <ImpactCard id={c.id} projectId={projectId} />
        </div>
      ))}
    </div>
  );
}
