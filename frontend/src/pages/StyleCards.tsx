// Página Agentes: palavras banidas (checadas no editor, sem IA) e trechos-modelo (exemplos que a IA imita).
import { useCallback, useEffect, useState } from "react";
import { IconBan, IconQuote, IconPlus, IconTrash, IconX, IconCheck, IconWorld, IconWand, IconLoader2 } from "@tabler/icons-react";
import { api } from "../lib/api";

export interface BannedTerm { id: string; term: string; isRegex: boolean; category: string; hint: string; severity: "avisar" | "bloquear"; active: boolean; }
export interface StyleSample { id: string; title: string; sceneType: string; excerpt: string; why: string; active: boolean; }

const CAT: Record<string, string> = { vicio_ia: "vício de IA", cliche: "clichê", anacronismo: "anacronismo", muleta_dialogo: "muleta de diálogo", outro: "outro" };
export const SCENE_TYPES: { k: string; label: string }[] = [
  { k: "geral", label: "Geral" }, { k: "dialogo", label: "Diálogo" }, { k: "acao", label: "Ação" },
  { k: "introspeccao", label: "Introspecção" }, { k: "ambiente", label: "Ambiente" }, { k: "tensao", label: "Tensão" },
];
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function BannedCard({ projectId }: { projectId: string }) {
  const [terms, setTerms] = useState<BannedTerm[]>([]);
  const [term, setTerm] = useState(""); const [hint, setHint] = useState(""); const [isRegex, setIsRegex] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => { const r = await api.get<{ terms: BannedTerm[] }>(`/projects/${projectId}/banned`); setTerms(r.terms.filter((t) => t.category !== "anacronismo")); }, [projectId]);
  useEffect(() => { void load().catch((e) => setErr(msg(e))); }, [load]);

  async function add() {
    if (term.trim().length < 2) return;
    setErr(null);
    try { await api.post(`/projects/${projectId}/banned`, { term: term.trim(), hint: hint.trim(), is_regex: isRegex }); setTerm(""); setHint(""); setIsRegex(false); await load(); }
    catch (e) { setErr(msg(e)); }
  }
  const patch = async (t: BannedTerm, b: Partial<{ active: boolean; severity: string }>) => { setTerms((l) => l.map((x) => (x.id === t.id ? { ...x, ...b } as BannedTerm : x))); await api.put(`/banned/${t.id}`, b).catch((e) => setErr(msg(e))); };
  const remove = async (t: BannedTerm) => { setTerms((l) => l.filter((x) => x.id !== t.id)); await api.del(`/banned/${t.id}`).catch((e) => setErr(msg(e))); };

  return (
    <section className="agents-guide sc-card">
      <h3><IconBan size={17} /> Palavras e expressões banidas</h3>
      <p className="muted sc-intro">Vícios de IA, clichês e muletas que você não quer no livro. A IA de escrita recebe a lista, e o editor do Manuscrito sublinha em vermelho cada ocorrência, sem gastar crédito.</p>
      {terms.length === 0 && (
        <button className="sc-starter" onClick={() => void api.post(`/projects/${projectId}/banned`, { starter: true }).then(load).catch((e) => setErr(msg(e)))}>
          <IconPlus size={14} /> Começar com a lista básica de vícios de IA (15 expressões)
        </button>
      )}
      <div className="sc-list">
        {terms.map((t) => (
          <div key={t.id} className={`sc-row${t.active ? "" : " off"}`}>
            <div className="grow">
              <b>{t.isRegex ? <code>/{t.term}/</code> : `“${t.term}”`}</b> <span className="sc-tag">{CAT[t.category] ?? t.category}</span>
              {t.hint && <div className="muted sc-hint">→ {t.hint}</div>}
            </div>
            <button className={`sc-sev ${t.severity}`} title="Avisar: sublinha. Bloquear: a IA é instruída a nunca usar e o sublinhado fica mais forte." onClick={() => void patch(t, { severity: t.severity === "avisar" ? "bloquear" : "avisar" })}>{t.severity}</button>
            <button className="cm-ico" title={t.active ? "Desligar" : "Ligar"} onClick={() => void patch(t, { active: !t.active })}>{t.active ? <IconCheck size={15} /> : <IconX size={15} />}</button>
            <button className="cm-ico" title="Apagar" onClick={() => void remove(t)}><IconTrash size={14} /></button>
          </div>
        ))}
      </div>
      <div className="sc-add">
        <input value={term} placeholder={isRegex ? "padrão, ex.: não era .{1,30}\\. Era" : "expressão, ex.: respirou fundo"} onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void add(); }} />
        <input value={hint} placeholder="o que fazer no lugar (opcional)" onChange={(e) => setHint(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void add(); }} />
        <label className="sc-regex"><input type="checkbox" checked={isRegex} onChange={(e) => setIsRegex(e.target.checked)} /> padrão</label>
        <button className="primary" disabled={term.trim().length < 2} onClick={() => void add()}>Banir</button>
      </div>
      {err && <div className="vt-err">{err}</div>}
    </section>
  );
}

interface Suggestion { termo: string; troca: string; motivo: string; on: boolean; }

/** Vocabulário do mundo: palavras e coisas que não existem neste mundo (anacronismos), com a troca certa. */
export function WorldVocabCard({ projectId }: { projectId: string }) {
  const [terms, setTerms] = useState<BannedTerm[]>([]);
  const [term, setTerm] = useState(""); const [hint, setHint] = useState("");
  const [sug, setSug] = useState<Suggestion[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [foco, setFoco] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => { const r = await api.get<{ terms: BannedTerm[] }>(`/projects/${projectId}/banned`); setTerms(r.terms.filter((t) => t.category === "anacronismo")); }, [projectId]);
  useEffect(() => { void load().catch((e) => setErr(msg(e))); }, [load]);
  async function add() {
    if (term.trim().length < 2) return;
    setErr(null);
    try { await api.post(`/projects/${projectId}/banned`, { term: term.trim(), hint: hint.trim() ? `use: ${hint.trim().replace(/^use:\s*/i, "")}` : "", category: "anacronismo", severity: "bloquear" }); setTerm(""); setHint(""); await load(); }
    catch (e) { setErr(msg(e)); }
  }
  async function suggest() {
    setBusy(true); setErr(null);
    try { const r = await api.post<{ palavras: Omit<Suggestion, "on">[] }>(`/projects/${projectId}/banned/suggest`, { foco: foco.trim() || undefined }); setSug(r.palavras.map((p) => ({ ...p, on: true }))); }
    catch (e) { setErr(msg(e)); }
    finally { setBusy(false); }
  }
  async function addPicked() {
    if (!sug) return;
    const items = sug.filter((s) => s.on).map((s) => ({ term: s.termo, hint: s.troca ? `use: ${s.troca}` : "", category: "anacronismo", severity: "bloquear" }));
    if (!items.length) { setSug(null); return; }
    setBusy(true);
    try { await api.post(`/projects/${projectId}/banned`, { items }); setSug(null); await load(); }
    catch (e) { setErr(msg(e)); }
    finally { setBusy(false); }
  }
  const remove = async (t: BannedTerm) => { setTerms((l) => l.filter((x) => x.id !== t.id)); await api.del(`/banned/${t.id}`).catch((e) => setErr(msg(e))); };
  const toggle = async (t: BannedTerm) => { setTerms((l) => l.map((x) => (x.id === t.id ? { ...x, active: !x.active } : x))); await api.put(`/banned/${t.id}`, { active: !t.active }).catch((e) => setErr(msg(e))); };
  return (
    <section className="agents-guide sc-card">
      <h3><IconWorld size={17} /> Vocabulário do mundo</h3>
      <p className="muted sc-intro">Palavras e coisas que não existem neste mundo (“carro”, “minuto”, “relógio”…) e o que usar no lugar. O Escritor e o Editor-chefe recebem a lista, o capítulo novo é conferido automaticamente antes da versão final, e o editor do Manuscrito sublinha cada ocorrência. Vale também para o plural.</p>
      {!sug && (
        <div className="sc-add">
          <input value={foco} placeholder="foco opcional da sugestão, ex.: medidas de tempo, transporte, religião" onChange={(e) => setFoco(e.target.value)} />
          <button disabled={busy} onClick={() => void suggest()}>{busy ? <><IconLoader2 size={14} className="spin" /> Pensando…</> : <><IconWand size={14} /> Sugerir com IA</>}</button>
        </div>
      )}
      {sug && (
        <div className="sv-sug">
          <div className="sv-sug-head"><b>{sug.length} sugestões</b> <span className="muted">desmarque o que existe no seu mundo</span>
            <span className="grow" /><button onClick={() => setSug(sug.map((s) => ({ ...s, on: !sug.every((x) => x.on) })))}>{sug.every((x) => x.on) ? "Desmarcar todas" : "Marcar todas"}</button></div>
          {sug.length === 0 && <p className="muted">Nada novo para sugerir.</p>}
          <div className="sv-sug-list">
            {sug.map((s, i) => (
              <label key={i} className={`sv-sug-row${s.on ? "" : " off"}`}>
                <input type="checkbox" checked={s.on} onChange={() => setSug(sug.map((x, j) => (j === i ? { ...x, on: !x.on } : x)))} />
                <span><b>{s.termo}</b>{s.troca && <> → <span>{s.troca}</span></>}{s.motivo && <small className="muted"> · {s.motivo}</small>}</span>
              </label>
            ))}
          </div>
          <div className="sv-sug-foot">
            <button className="primary" disabled={busy || !sug.some((s) => s.on)} onClick={() => void addPicked()}><IconCheck size={14} /> Adicionar {sug.filter((s) => s.on).length} ao vocabulário</button>
            <button onClick={() => setSug(null)}>Cancelar</button>
          </div>
        </div>
      )}
      <div className="sc-list">
        {terms.map((t) => (
          <div key={t.id} className={`sc-row${t.active ? "" : " off"}`}>
            <div className="grow"><b>“{t.term}”</b>{t.hint && <span className="muted sc-hint"> → {t.hint.replace(/^use:\s*/i, "")}</span>}</div>
            <button className="cm-ico" title={t.active ? "Desligar" : "Ligar"} onClick={() => void toggle(t)}>{t.active ? <IconCheck size={15} /> : <IconX size={15} />}</button>
            <button className="cm-ico" title="Apagar" onClick={() => void remove(t)}><IconTrash size={14} /></button>
          </div>
        ))}
      </div>
      <div className="sc-add">
        <input value={term} placeholder="palavra que não existe, ex.: carro" onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void add(); }} />
        <input value={hint} placeholder="o que usar no lugar, ex.: carroça" onChange={(e) => setHint(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void add(); }} />
        <button className="primary" disabled={term.trim().length < 2} onClick={() => void add()}>Adicionar</button>
      </div>
      {err && <div className="vt-err">{err}</div>}
    </section>
  );
}

export function SamplesCard({ projectId }: { projectId: string }) {
  const [samples, setSamples] = useState<StyleSample[]>([]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ title: "", sceneType: "geral", excerpt: "", why: "" });
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => { const r = await api.get<{ samples: StyleSample[] }>(`/projects/${projectId}/style-samples`); setSamples(r.samples); }, [projectId]);
  useEffect(() => { void load().catch((e) => setErr(msg(e))); }, [load]);

  async function add() {
    setErr(null);
    try {
      await api.post(`/projects/${projectId}/style-samples`, { title: draft.title, scene_type: draft.sceneType, excerpt: draft.excerpt, why: draft.why });
      setDraft({ title: "", sceneType: "geral", excerpt: "", why: "" }); setOpen(false); await load();
    } catch (e) { setErr(msg(e)); }
  }
  const toggle = async (s: StyleSample) => { setSamples((l) => l.map((x) => (x.id === s.id ? { ...x, active: !x.active } : x))); await api.put(`/style-samples/${s.id}`, { active: !s.active }).catch((e) => setErr(msg(e))); };
  const remove = async (s: StyleSample) => { setSamples((l) => l.filter((x) => x.id !== s.id)); await api.del(`/style-samples/${s.id}`).catch((e) => setErr(msg(e))); };

  return (
    <section className="agents-guide sc-card">
      <h3><IconQuote size={17} /> Trechos-modelo</h3>
      <p className="muted sc-intro">Trechos seus que mostram a voz do livro. A IA de escrita recebe os ativos como exemplo do que imitar (o jeito, nunca as frases). No Manuscrito, selecione um trecho e escolha <b>Mais → Guardar como trecho-modelo</b>.</p>
      <div className="sc-list">
        {samples.map((s) => (
          <div key={s.id} className={`sc-sample${s.active ? "" : " off"}`}>
            <div className="sc-row">
              <b className="grow">{s.title || "Trecho"} <span className="sc-tag">{SCENE_TYPES.find((t) => t.k === s.sceneType)?.label ?? s.sceneType}</span></b>
              <button className="cm-ico" title={s.active ? "Desligar" : "Ligar"} onClick={() => void toggle(s)}>{s.active ? <IconCheck size={15} /> : <IconX size={15} />}</button>
              <button className="cm-ico" title="Apagar" onClick={() => void remove(s)}><IconTrash size={14} /></button>
            </div>
            <div className="sc-excerpt">{s.excerpt.length > 360 ? `${s.excerpt.slice(0, 360)}…` : s.excerpt}</div>
            {s.why && <div className="muted sc-hint">O que imitar: {s.why}</div>}
          </div>
        ))}
        {samples.length === 0 && !open && <p className="muted sc-hint">Nenhum trecho ainda.</p>}
      </div>
      {open ? (
        <div className="sc-form">
          <div className="sc-add">
            <input value={draft.title} placeholder="nome (ex.: briga no quartel)" onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            <select value={draft.sceneType} onChange={(e) => setDraft({ ...draft, sceneType: e.target.value })}>{SCENE_TYPES.map((t) => <option key={t.k} value={t.k}>{t.label}</option>)}</select>
          </div>
          <textarea rows={6} value={draft.excerpt} placeholder="Cole o trecho aqui" onChange={(e) => setDraft({ ...draft, excerpt: e.target.value })} />
          <input value={draft.why} placeholder="O que a IA deve imitar aqui? (ex.: subtexto nas falas, frases curtas na ação)" onChange={(e) => setDraft({ ...draft, why: e.target.value })} />
          <div className="sc-add"><span className="grow" /><button onClick={() => setOpen(false)}>Cancelar</button><button className="primary" disabled={draft.excerpt.trim().length < 20} onClick={() => void add()}>Guardar trecho</button></div>
        </div>
      ) : (
        <button className="sc-starter" onClick={() => setOpen(true)}><IconPlus size={14} /> Colar um trecho</button>
      )}
      {err && <div className="vt-err">{err}</div>}
    </section>
  );
}
