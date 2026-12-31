// Cartões que aparecem nas respostas do Condutor: pergunta com opções, amostras de voz, nomes, contradições,
// resumo de fase e o que foi gravado na bíblia naquela resposta.
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../../lib/api";
import { IconStarFilled, IconCheck, IconArrowBackUp, IconX, IconPencil, IconClock, IconWand, IconAlertTriangle, IconUsers, IconLoader2, IconLayoutList } from "@tabler/icons-react";
import type { Applied, Card, Conflict, NameSug, Question, Sample, SendKind } from "./types";

const L = (i: number) => String.fromCharCode(65 + i);

/** Markdown mínimo: parágrafos, listas com "- " e **negrito**. */
export function Rich({ text }: { text: string }) {
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith("**") && p.endsWith("**") ? <b key={i}>{p.slice(2, -2)}</b> : <Fragment key={i}>{p}</Fragment>));
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  const flush = () => { if (list.length) { blocks.push(<ul key={`u${blocks.length}`}>{list.map((l, i) => <li key={i}>{inline(l)}</li>)}</ul>); list = []; } };
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (/^[-•*] /.test(t)) { list.push(t.slice(2)); continue; }
    flush();
    if (t) blocks.push(<p key={`p${blocks.length}`}>{inline(t)}</p>);
  }
  flush();
  return <div className="st-rich">{blocks}</div>;
}

export function QuestionCard({ q, active, onSend, onOther }: { q: Question; active: boolean; onSend: (text: string, kind: SendKind) => void; onOther: () => void }) {
  const open = q.opcoes.length === 0;
  return (
    <div className={`st-q${active ? "" : " past"}`}>
      {q.decidindo && <div className="st-q-what">{q.decidindo}</div>}
      {q.por_que && <div className="st-q-why">{q.por_que}</div>}
      <div className="st-q-text">{q.texto}</div>
      {!open && (
        <div className="st-opts">
          {q.opcoes.map((o, i) => {
            const rec = q.recomendada === i + 1;
            return (
              <button key={i} className={`st-opt${rec ? " rec" : ""}`} disabled={!active} onClick={() => onSend(`${L(i)}) ${o.texto}`, "option")}>
                <span className="st-opt-l">{L(i)}</span>
                <span className="st-opt-body">
                  {rec && <span className="st-rec"><IconStarFilled size={10} /> Recomendada</span>}
                  <span className="st-opt-t">{o.texto}</span>
                  {o.consequencia && <span className="st-opt-c">→ {o.consequencia}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {q.recomendada && q.motivo && <div className="st-q-rec"><IconStarFilled size={11} /> Recomendo a {L(q.recomendada - 1)}: {q.motivo}</div>}
      {active && (
        <div className="st-q-exits">
          <button onClick={onOther}><IconPencil size={13} /> {open ? "Responder" : "Outra coisa"}</button>
          {!open && <button onClick={() => onSend("Decide você.", "decide")}><IconWand size={13} /> Decide você</button>}
          <button onClick={() => onSend("Deixa em aberto por enquanto.", "later")}><IconClock size={13} /> Deixa em aberto</button>
        </div>
      )}
    </div>
  );
}

export function SamplesCard({ samples, kind, active, onSend }: { samples: Sample[]; kind?: string; active: boolean; onSend: (text: string, kind: SendKind, attach?: string) => void }) {
  const [mix, setMix] = useState<number[]>([]);
  const fight = kind === "luta";
  const att = (idx: number[]) => idx.map((i) => `[Amostra ${L(i)} — ${samples[i].rotulo}]\n${samples[i].texto}`).join("\n\n");
  return (
    <div className="st-samples">
      <div className="st-q-what">{fight ? "Escolha como são as lutas do livro" : "Escolha a voz do livro"}</div>
      {samples.map((s, i) => (
        <div key={i} className="st-sample">
          <div className="st-sample-head">
            <b>{L(i)}. {s.rotulo}</b> <span className="muted">{s.como}</span>
            {active && !fight && <label className="st-mix"><input type="checkbox" checked={mix.includes(i)} onChange={(e) => setMix(e.target.checked ? [...mix, i].slice(-2) : mix.filter((x) => x !== i))} /> misturar</label>}
          </div>
          <p>{s.texto}</p>
          {active && <button className="primary" onClick={() => onSend(fight ? `Nas lutas, o registro principal é ${s.rotulo}.` : `Escolho a amostra ${L(i)} (${s.rotulo}).`, "sample", att([i]))}><IconCheck size={14} /> Escolher esta</button>}
        </div>
      ))}
      {active && fight && (
        <button className="primary" onClick={() => onSend("Quero os três registros, trocando conforme o momento da luta.", "sample")}>Usar os três, conforme o momento</button>
      )}
      {active && mix.length === 2 && (
        <button className="primary" onClick={() => onSend(`Quero uma mistura das amostras ${L(mix[0])} e ${L(mix[1])}.`, "sample", att(mix))}>Misturar {L(mix[0])} e {L(mix[1])}</button>
      )}
    </div>
  );
}

export function NamesCard({ names, kind, active, onSend }: { names: NameSug[]; kind?: string; active: boolean; onSend: (text: string, kind: SendKind) => void }) {
  const [sel, setSel] = useState<string[]>([]);
  return (
    <div className="st-names">
      <div className="st-q-what">Nomes sugeridos pelo Linguista{kind ? ` (${kind})` : ""}</div>
      <div className="st-name-list">
        {names.map((n) => (
          <button key={n.nome} disabled={!active} className={`st-name${sel.includes(n.nome) ? " on" : ""}${n.parecido ? " warn" : ""}`}
            title={n.parecido ? "Parecido com um nome que já existe" : n.nota} onClick={() => setSel(sel.includes(n.nome) ? sel.filter((x) => x !== n.nome) : [...sel, n.nome])}>
            {n.nome}{n.nota && <small> · {n.nota}</small>}{n.parecido && <IconAlertTriangle size={12} />}
          </button>
        ))}
      </div>
      {active && (
        <div className="st-q-exits">
          <button className="primary" disabled={!sel.length} onClick={() => onSend(`Gostei ${sel.length > 1 ? "destes nomes" : "deste nome"}: ${sel.join(", ")}.`, "names")}><IconCheck size={13} /> Usar {sel.length > 1 ? "os selecionados" : "o selecionado"}</button>
          <button onClick={() => onSend("Nenhum desses me agradou. Sugira outros, em outra direção.", "names")}>Outros nomes</button>
        </div>
      )}
    </div>
  );
}

export function ConflictCard({ c, onResolve }: { c: Conflict; onResolve: (choice: "manter" | "trocar") => void }) {
  return (
    <div className={`st-conflict${c.resolved ? " done" : ""}`}>
      <div className="st-q-what"><IconAlertTriangle size={14} /> Contradição com a bíblia: {c.title}</div>
      <div className="st-conflict-grid">
        <div><span className="muted">Decidido antes</span><p>{c.atual}</p></div>
        <div><span className="muted">Nova versão</span><p>{c.novo}</p></div>
      </div>
      {c.resolved ? <div className="muted st-small">{c.resolved === "trocar" ? "Você trocou pela nova versão." : "Você manteve a versão anterior."}</div> : (
        <div className="st-q-exits">
          <button onClick={() => onResolve("manter")}>Manter a anterior</button>
          <button className="primary" onClick={() => onResolve("trocar")}>Trocar pela nova</button>
        </div>
      )}
    </div>
  );
}

export function PhaseCard({ f, title, active, onApprove, onAdjust }: { f: NonNullable<Card["fase"]>; title: string; active: boolean; onApprove: () => void; onAdjust: () => void }) {
  return (
    <div className={`st-phase-card${f.aprovada ? " done" : ""}`}>
      <div className="st-q-what"><IconCheck size={14} /> Resumo da fase {title} — para aprovação</div>
      <Rich text={f.resumo} />
      {f.aprovada ? <div className="muted st-small">Fase aprovada.</div> : active && (
        <div className="st-q-exits">
          <button className="primary" onClick={onApprove}><IconCheck size={14} /> Aprovar a fase</button>
          <button onClick={onAdjust}><IconPencil size={13} /> Ajustar algo antes</button>
        </div>
      )}
    </div>
  );
}

const OP_LABEL: Record<string, string> = { decidido: "Decidido", proposta: "Proposta", aberto: "Em aberto", arquivado: "Arquivado" };
export function RecordChips({ recs, onAct }: { recs: Applied[]; onAct: (id: string, action: "desfazer" | "aprovar" | "recusar") => void }) {
  const [done, setDone] = useState<Record<string, string>>({});
  const shown = recs.filter((r) => r.status && !r.skipped);
  if (!shown.length) return null;
  const act = (id: string, a: "desfazer" | "aprovar" | "recusar") => { setDone({ ...done, [id]: a }); onAct(id, a); };
  const DONE: Record<string, string> = { desfazer: "desfeito", aprovar: "aprovado", recusar: "recusado" };
  return (
    <div className="st-recs">
      {shown.map((r) => {
        const d = r.itemId ? done[r.itemId] : undefined;
        return (
          <span key={`${r.key}${r.itemId}`} className={`st-rec-chip s-${r.status}${d ? " acted" : ""}`}>
            {r.status === "decidido" ? <IconCheck size={11} /> : r.status === "proposta" ? <IconUsers size={11} /> : <IconClock size={11} />}
            {OP_LABEL[r.status!] ?? r.status}: {r.title}
            {d ? <em> · {DONE[d]}</em> : <>
              {r.itemId && r.status === "decidido" && <button title="Desfazer (volta a ser proposta)" onClick={() => act(r.itemId!, "desfazer")}><IconArrowBackUp size={12} /></button>}
              {r.itemId && r.status === "proposta" && <>
                <button title="Aprovar" onClick={() => act(r.itemId!, "aprovar")}><IconCheck size={12} /></button>
                <button title="Recusar" onClick={() => act(r.itemId!, "recusar")}><IconX size={12} /></button>
              </>}
            </>}
          </span>
        );
      })}
    </div>
  );
}

/** Tarefa do Arquiteto ou do Diretor de elenco pedida pelo Condutor: acompanha até terminar e leva à tela Roteiro. */
export function TaskCard({ t, projectId }: { t: NonNullable<Card["tarefa"]>; projectId: string }) {
  const [job, setJob] = useState<{ status: string; result: any; error: string | null } | null>(null);
  useEffect(() => {
    if (!t.id) return;
    let stop = false;
    const tick = async () => {
      try { const r = await api.get<{ job: { status: string; result: any; error: string | null } }>(`/projects/${projectId}/outline/jobs/${t.id}`); if (!stop) setJob(r.job); if (r.job.status === "running" && !stop) window.setTimeout(tick, 3000); }
      catch { if (!stop) window.setTimeout(tick, 6000); }
    };
    void tick();
    return () => { stop = true; };
  }, [t.id, projectId]);
  const aba = t.kind === "arco" ? "arco" : t.kind === "elenco" ? "elenco" : "capitulos";
  const r = job?.result;
  const summary = !r ? "" : t.kind === "arco" ? `${r.momentos} momentos, ${r.capitulos_total} capítulos sugeridos` : t.kind === "capitulos" ? `${r.capitulos} capítulos, ${r.segredos} segredos, ${r.promessas} promessas`
    : t.kind === "cenas" ? `${r.cenas} cenas nos capítulos ${(r.capitulos ?? []).join(", ")}` : `${(r.candidatos ?? []).length} candidatos`;
  return (
    <div className="st-task">
      <div className="st-q-what"><IconLayoutList size={14} /> {t.label}</div>
      {t.error ? <div className="st-small" style={{ color: "var(--danger)" }}>{t.error}</div>
        : !job || job.status === "running" ? <div className="st-small muted"><IconLoader2 size={13} className="spin" /> {t.kind === "elenco" ? "O Diretor de elenco" : "O Arquiteto"} está trabalhando (pode levar alguns minutos)…</div>
        : job.status === "failed" ? <div className="st-small" style={{ color: "var(--danger)" }}>Não deu certo: {job.error}</div>
        : <div className="st-small"><IconCheck size={13} /> Pronto: {summary}.{r?.checagens?.length ? ` ${r.checagens.length} checagens do Arquiteto.` : ""}</div>}
      <Link className="nc-btn-link" to={`/worlds/${projectId}/criacao/roteiro?aba=${aba}`}>Abrir no Roteiro para revisar e aprovar</Link>
    </div>
  );
}

interface ImpactItem { tipo: "cena" | "capitulo_planejado" | "capitulo" | "ficha"; ref: string; titulo: string; problema: string; correcao: any; estado: string; }
interface Impact { id: string; title: string; before: string; after: string; status: string; result: { itens: ImpactItem[]; analisados?: number } | null; error: string | null; }
const TIPO: Record<string, string> = { cena: "Cena roteirizada", capitulo_planejado: "Capítulo planejado", capitulo: "Capítulo escrito", ficha: "Ficha" };

/** O que uma decisão alterada afeta, com a correção de cada item para o autor aplicar ou ignorar. */
export function ImpactCard({ id, projectId }: { id: string; projectId: string }) {
  const [imp, setImp] = useState<Impact | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = async () => { try { const r = await api.get<{ impact: Impact }>(`/projects/${projectId}/impacts/${id}`); setImp(r.impact); return r.impact; } catch (e) { setErr((e as Error).message); return null; } };
  useEffect(() => {
    let stop = false;
    const tick = async () => { const i = await load(); if (!stop && i?.status === "running") window.setTimeout(tick, 3000); };
    void tick();
    return () => { stop = true; };
  }, [id, projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  async function act(i: number, action: "aplicar" | "ignorar") {
    setErr(null);
    try { await api.post(`/projects/${projectId}/impacts/${id}/items/${i}`, { action }); await load(); } catch (e) { setErr((e as Error).message); }
  }
  if (!imp) return <div className="st-impact"><IconLoader2 size={13} className="spin" /> Carregando…</div>;
  const itens = imp.result?.itens ?? [];
  const what = (it: ImpactItem) => {
    const c = it.correcao ?? {};
    if (it.tipo === "cena") return Object.entries(c.campos ?? {}).map(([k, v]) => `${k}: ${v}`).join(" · ");
    if (it.tipo === "capitulo_planejado") return c.resumo ?? "";
    if (it.tipo === "capitulo") return c.trecho ? `"${c.trecho}" → "${c.substituicao ?? ""}"` : "";
    return c.nota ?? "";
  };
  return (
    <div className="st-impact">
      <div className="st-q-what"><IconAlertTriangle size={14} /> O que a mudança em "{imp.title}" afeta</div>
      {imp.status === "running" && <div className="st-small muted"><IconLoader2 size={13} className="spin" /> O Guardião está procurando cenas, capítulos e fichas que usavam a versão antiga…</div>}
      {imp.status === "failed" && <div className="st-small" style={{ color: "var(--danger)" }}>Não deu certo: {imp.error}</div>}
      {imp.status === "done" && !itens.length && <div className="st-small"><IconCheck size={13} /> Nada do que já existe usava a versão antiga{imp.result?.analisados ? ` (${imp.result.analisados} itens conferidos)` : ""}.</div>}
      {itens.map((it, i) => (
        <div key={i} className={`st-impact-item st-${it.estado.replace(/\s/g, "_")}`}>
          <div className="st-impact-head"><span className="st-impact-tipo">{TIPO[it.tipo] ?? it.tipo}</span><b className="grow">{it.titulo}</b>{it.estado !== "pendente" && <em>{it.estado}</em>}</div>
          <div>{it.problema}</div>
          {what(it) && <div className="st-impact-fix">Correção: {what(it)}</div>}
          {it.estado === "pendente" && (
            <div className="st-q-exits">
              <button className="primary" onClick={() => void act(i, "aplicar")}>{it.tipo === "capitulo" ? "Mandar para a Sala de Revisão" : it.tipo === "ficha" ? "Anotar na ficha" : "Aplicar (volta para proposta)"}</button>
              <button onClick={() => void act(i, "ignorar")}>Ignorar</button>
            </div>
          )}
        </div>
      ))}
      {err && <div className="st-small" style={{ color: "var(--danger)" }}>{err}</div>}
    </div>
  );
}
