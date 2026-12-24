// Regras aprendidas: cada correção do autor vira uma regra (escopo, medida, exemplo errado/certo) que o Escritor,
// o Editor-chefe, a IA na seleção, o Planejador, o Arquiteto e os revisores de Prosa e Diálogo seguem.
import { useCallback, useEffect, useState } from "react";
import { IconCheck, IconX, IconPencil, IconTrash, IconSparkles, IconLoader2, IconPlus, IconPlayerPause, IconPlayerPlay } from "@tabler/icons-react";
import { api, ApiError } from "../lib/api";

interface Rule {
  id: string; rule: string; scope: "geral" | "personagem" | "cena"; scope_value: string; intensity: "sempre" | "com_medida";
  wrong: string; right_text: string; why: string; source: string; status: "ativa" | "proposta" | "desativada";
}
type Draft = Omit<Rule, "id" | "source" | "status">;
const EMPTY: Draft = { rule: "", scope: "geral", scope_value: "", intensity: "com_medida", wrong: "", right_text: "", why: "" };
const SOURCE: Record<string, string> = { autor: "escrita por você", edicao: "das suas edições", condutor: "da conversa com o Condutor" };
const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error)?.message ?? String(e));

function RuleForm({ v, onSave, onCancel }: { v: Draft; onSave: (d: Draft) => void; onCancel: () => void }) {
  const [d, setD] = useState<Draft>(v);
  return (
    <div className="rules-form">
      <label><span>Regra</span><input value={d.rule} onChange={(e) => setD({ ...d, rule: e.target.value })} placeholder="ex.: Não usar metáfora para descrever o poder; dizer o que é." /></label>
      <div className="rules-grid">
        <label><span>Vale para</span><select value={d.scope} onChange={(e) => setD({ ...d, scope: e.target.value as Draft["scope"] })}>
          <option value="geral">o livro todo</option><option value="personagem">um personagem</option><option value="cena">um tipo de cena</option></select></label>
        {d.scope !== "geral" && <label><span>{d.scope === "personagem" ? "Personagem" : "Tipo de cena"}</span><input value={d.scope_value} onChange={(e) => setD({ ...d, scope_value: e.target.value })} placeholder={d.scope === "personagem" ? "ex.: Kael" : "ex.: luta"} /></label>}
        <label><span>Medida</span><select value={d.intensity} onChange={(e) => setD({ ...d, intensity: e.target.value as Draft["intensity"] })}>
          <option value="com_medida">com medida (sem exagerar)</option><option value="sempre">sempre, sem exceção</option></select></label>
      </div>
      <div className="rules-grid">
        <label><span>Errado (exemplo)</span><textarea rows={2} value={d.wrong} onChange={(e) => setD({ ...d, wrong: e.target.value })} /></label>
        <label><span>Certo (exemplo)</span><textarea rows={2} value={d.right_text} onChange={(e) => setD({ ...d, right_text: e.target.value })} /></label>
      </div>
      <div className="rules-acts"><button className="primary" disabled={d.rule.trim().length < 3} onClick={() => onSave(d)}><IconCheck size={14} /> Salvar</button><button onClick={onCancel}>Cancelar</button></div>
    </div>
  );
}

export function RulesCard({ projectId }: { projectId: string }) {
  const base = `/projects/${projectId}/rules`;
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<Draft | null>(null);
  const [say, setSay] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setRules((await api.get<{ rules: Rule[] }>(base)).rules); } catch (e) { setErr(errMsg(e)); } }, [base]);
  useEffect(() => { void load(); }, [load]);
  const act = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); await load(); } catch (e) { setErr(errMsg(e)); } };
  const props = (rules ?? []).filter((r) => r.status === "proposta");
  const others = (rules ?? []).filter((r) => r.status !== "proposta");

  async function formulate() {
    setBusy(true); setErr(null);
    try {
      const r = await api.post<{ rules: Draft[] }>(`${base}/formulate`, { text: say.trim() });
      if (!r.rules.length) setErr("A IA não conseguiu tirar uma regra disso. Tente explicar com um exemplo.");
      else { setAdding(r.rules[0]); if (r.rules.length > 1) setErr(`A IA sugeriu ${r.rules.length} regras; mostrei a primeira. Salve e formule de novo para as outras.`); }
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }

  const view = (r: Rule) => (
    <div key={r.id} className={`rules-item st-${r.status}`}>
      {editing === r.id ? (
        <RuleForm v={r} onCancel={() => setEditing(null)} onSave={(d) => act(async () => { await api.put(`${base}/${r.id}`, d); setEditing(null); })} />
      ) : (
        <>
          <div className="rules-head">
            <span className={`rules-int ${r.intensity}`}>{r.intensity === "sempre" ? "sempre" : "com medida"}</span>
            <b className="grow">{r.rule}</b>
          </div>
          <div className="rules-meta muted">
            {r.scope === "personagem" ? `Só para ${r.scope_value}` : r.scope === "cena" ? `Só em cenas de ${r.scope_value}` : "Livro todo"} · {SOURCE[r.source] ?? r.source}{r.status === "desativada" ? " · desativada" : ""}
          </div>
          {(r.wrong || r.right_text) && <div className="rules-ex">{r.wrong && <div><span>Errado</span> {r.wrong}</div>}{r.right_text && <div><span>Certo</span> {r.right_text}</div>}</div>}
          {r.why && <div className="rules-meta muted">{r.why}</div>}
          <div className="rules-acts">
            {r.status === "proposta" && <>
              <button className="primary" onClick={() => act(() => api.put(`${base}/${r.id}`, { status: "ativa" }))}><IconCheck size={13} /> Aprovar</button>
              <button onClick={() => setEditing(r.id)}><IconPencil size={13} /> Ajustar</button>
              <button onClick={() => act(() => api.del(`${base}/${r.id}`))}><IconX size={13} /> Recusar</button>
            </>}
            {r.status !== "proposta" && <>
              <button onClick={() => setEditing(r.id)}><IconPencil size={13} /> Editar</button>
              {r.status === "ativa"
                ? <button onClick={() => act(() => api.put(`${base}/${r.id}`, { status: "desativada" }))}><IconPlayerPause size={13} /> Desativar</button>
                : <button onClick={() => act(() => api.put(`${base}/${r.id}`, { status: "ativa" }))}><IconPlayerPlay size={13} /> Reativar</button>}
              <button title="Apagar" onClick={() => { if (window.confirm(`Apagar a regra "${r.rule}"?`)) void act(() => api.del(`${base}/${r.id}`)); }}><IconTrash size={13} /></button>
            </>}
          </div>
        </>
      )}
    </div>
  );

  return (
    <section className="agents-guide rules-card">
      <h3>Regras aprendidas</h3>
      <p className="muted">Cada correção sua vira uma regra que o Escritor, o Editor-chefe, a IA na seleção, o Planejador, o Arquiteto e os revisores de Prosa e Diálogo passam a seguir. Elas nascem de três jeitos: o que você corrige na conversa com o Condutor, "Aprender com minhas edições" (no Manuscrito, aba Versões de um capítulo escrito pela IA) e o que você escreve aqui.</p>
      <div className="rules-teach">
        <textarea rows={2} value={say} onChange={(e) => setSay(e.target.value)} placeholder="Escreva a correção do seu jeito, ex.: o Kael não faz piada quando está com medo; ele fica quieto e conta coisas." />
        <div className="rules-acts">
          <button className="primary" disabled={busy || say.trim().length < 5} onClick={() => void formulate()}>{busy ? <IconLoader2 size={14} className="spin" /> : <IconSparkles size={14} />} Transformar em regra</button>
          <button onClick={() => setAdding({ ...EMPTY })}><IconPlus size={14} /> Escrever a regra eu mesmo</button>
        </div>
      </div>
      {adding && <RuleForm v={adding} onCancel={() => setAdding(null)} onSave={(d) => act(async () => { await api.post(base, d); setAdding(null); setSay(""); })} />}
      {err && <div className="agents-err">{err}</div>}
      {props.length > 0 && <><div className="rules-label">Propostas para você aprovar ({props.length})</div>{props.map(view)}</>}
      {rules && !rules.length && !adding && <p className="muted">Nenhuma regra ainda.</p>}
      {others.length > 0 && <><div className="rules-label">Em uso ({others.filter((r) => r.status === "ativa").length})</div>{others.map(view)}</>}
    </section>
  );
}
