// Agentes de IA do mundo: modelo de cada um (com atalhos), criatividade, instruções extras e Guia de Estilo.
import { useEffect, useMemo, useRef, useState } from "react";
import { IconRobot, IconRestore, IconChevronDown, IconChevronRight, IconCheck } from "@tabler/icons-react";
import { api } from "../lib/api";
import { RulesCard } from "./RulesCard";
import { ProviderCard } from "./ChatMode";
import { BannedCard, SamplesCard, WorldVocabCard } from "./StyleCards";

interface ModelInfo { id: string; label: string; vendor: string; price: [number, number]; note?: string; }
interface Agent {
  key: string; name: string; group: "escrita" | "revisao" | "memoria" | "criacao"; description: string; phase: number;
  presets: string[]; defaultModel: string; fallback: string | null; defaultTemperature: number;
  model: string; customModel: boolean; temperature: number; enabled: boolean; instructions: string;
}

const GROUPS: { key: Agent["group"]; title: string; hint: string }[] = [
  { key: "escrita", title: "Escrita", hint: "Quem escreve, planeja e reescreve." },
  { key: "revisao", title: "Sala de Revisão", hint: "Especialistas que comentam o texto — cada um olha uma coisa só." },
  { key: "memoria", title: "Memória do mundo", hint: "Mantém a bíblia e os resumos em dia depois de cada capítulo." },
  { key: "criacao", title: "Criação do livro", hint: "Criar do zero em conversa: o Condutor fala com você; o Guardião e o Linguista trabalham por trás." },
];
type AgentPatch = { model?: string | null; temperature?: number | null; enabled?: boolean; instructions?: string };

const PHASE_LABEL: Record<number, string> = { 2: "entra na fase 2 (IA na seleção)", 3: "entra na fase 3 (Sala de Revisão)", 4: "entra na fase 4 (próximo capítulo)" };
const ACTIVE_PHASE = 5; // fases já publicadas: agentes dessas fases estão em uso
const REVIEW_WHERE = "em uso na aba Revisão do Manuscrito";
const WHERE_ACTIVE: Record<string, string> = {
  selection: "em uso no Manuscrito (selecione um trecho)",
  continuity: REVIEW_WHERE, world_rules: REVIEW_WHERE, dialogue: REVIEW_WHERE, prose: REVIEW_WHERE,
  structure: REVIEW_WHERE, grammar: REVIEW_WHERE, repetition: REVIEW_WHERE,
  planner: "em uso em Próximo capítulo", writer: "em uso em Próximo capítulo", chief_editor: "em uso em Próximo capítulo",
  archivist: "em uso depois de aprovar um capítulo novo", summarizer: "completa resumos que faltam antes de planejar",
  conductor: "em uso na Criação (mundos criados do zero)", guardian: "em uso ao aprovar cada fase da Criação", linguist: "em uso quando o Condutor sugere nomes", critic: "em uso na Sala de Revisão e no Próximo capítulo", analyst: "em uso no Manuscrito (Nota para a IA → Analisar com IA)", learner: "em uso em Regras aprendidas e em Aprender com minhas edições", architect: "em uso na tela Roteiro (arco, capítulos e cenas)", casting: "em uso quando você pede sugestões de elenco",
};

interface Usage { agent_key: string; calls: number; failures: number; cost_usd: number; }
const usd = (v: number) => `US$ ${v < 0.01 && v > 0 ? v.toFixed(4).replace(".", ",") : v.toFixed(2).replace(".", ",")}`;

const price = (m?: ModelInfo) => (m ? `US$ ${m.price[0].toLocaleString("pt-BR")} / ${m.price[1].toLocaleString("pt-BR")} por 1M tokens` : "preço conforme o OpenRouter");
const creativity = (t: number) => (t <= 0.25 ? "preciso" : t <= 0.55 ? "equilibrado" : t <= 0.9 ? "criativo" : "bem solto");

function AgentCard({ a, models, usage, onChange }: { a: Agent; models: Map<string, ModelInfo>; usage?: Usage; onChange: (key: string, patch: AgentPatch) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(!models.has(a.model));
  const [customId, setCustomId] = useState(models.has(a.model) ? "" : a.model);
  const [temp, setTemp] = useState(a.temperature);
  const [instr, setInstr] = useState(a.instructions);
  const [saved, setSaved] = useState(false);
  const m = models.get(a.model);

  const done = async (p: AgentPatch) => { await onChange(a.key, p); setSaved(true); setTimeout(() => setSaved(false), 1500); };

  return (
    <div className={`agent-card${a.enabled ? "" : " off"}`}>
      <div className="agent-head">
        <div className="agent-name grow">{a.name} {saved && <IconCheck size={14} color="var(--success)" />}</div>
        {a.phase <= ACTIVE_PHASE
          ? <span className="agent-phase active">ativo</span>
          : <span className="agent-phase">{PHASE_LABEL[a.phase] ?? ""}</span>}
      </div>
      <div className="agent-desc muted">{a.description}</div>
      {a.phase <= ACTIVE_PHASE && (
        <div className="agent-usage muted">
          {WHERE_ACTIVE[a.key] ?? ""}{usage ? ` · últimos 30 dias: ${usage.calls} ${usage.calls === 1 ? "uso" : "usos"}, ${usd(usage.cost_usd)}${usage.failures ? ` (${usage.failures} com erro)` : ""}` : ""}
        </div>
      )}

      {a.presets.length > 0 && (
        <div className="agent-presets">
          {a.presets.map((id) => {
            const p = models.get(id);
            return (
              <button key={id} className={a.model === id ? "on" : ""} onClick={() => { setCustom(false); void done({ model: id }); }} title={p ? price(p) : id}>
                {p?.label ?? id}{id === a.defaultModel ? " · padrão" : ""}
              </button>
            );
          })}
        </div>
      )}

      <div className="agent-model">
        <select value={custom ? "__custom" : a.model} onChange={(e) => {
          if (e.target.value === "__custom") { setCustom(true); return; }
          setCustom(false); void done({ model: e.target.value });
        }}>
          {[...models.values()].map((x) => <option key={x.id} value={x.id}>{x.label} — {x.vendor}{x.id === a.defaultModel ? " (padrão)" : ""}</option>)}
          <option value="__custom">Outro modelo do OpenRouter…</option>
        </select>
        {custom && (
          <input value={customId} placeholder="empresa/modelo, ex.: x-ai/grok-4.7" onChange={(e) => setCustomId(e.target.value)}
            onBlur={() => { if (customId.trim() && customId.trim() !== a.model) void done({ model: customId.trim() }); }} />
        )}
        <div className="agent-price muted">{price(m)}{m?.note ? ` · ${m.note}` : ""}</div>
      </div>

      <button className="agent-more" onClick={() => setOpen((o) => !o)}>
        {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />} Ajustes
      </button>
      {open && (
        <div className="agent-adv">
          <label>Criatividade: <strong>{creativity(temp)}</strong> ({temp.toFixed(2)})
            <input type="range" min={0} max={1.2} step={0.05} value={temp} onChange={(e) => setTemp(Number(e.target.value))}
              onMouseUp={() => void done({ temperature: temp })} onTouchEnd={() => void done({ temperature: temp })} onKeyUp={() => void done({ temperature: temp })} />
          </label>
          <label>Instruções extras para este agente
            <textarea rows={3} value={instr} placeholder="ex.: seja duro com advérbios terminados em -mente"
              onChange={(e) => setInstr(e.target.value)} onBlur={() => { if (instr !== a.instructions) void done({ instructions: instr }); }} />
          </label>
          <div className="row" style={{ gap: 8 }}>
            <label className="agent-toggle"><input type="checkbox" checked={a.enabled} onChange={(e) => void done({ enabled: e.target.checked })} /> ativo</label>
            <span className="grow" />
            {(a.customModel || a.temperature !== a.defaultTemperature) && (
              <button onClick={() => { setCustom(false); setTemp(a.defaultTemperature); void done({ model: null, temperature: null }); }}>
                <IconRestore size={14} /> Voltar ao padrão
              </button>
            )}
          </div>
          {a.fallback && <div className="muted" style={{ fontSize: 12 }}>Reserva automática se o modelo sair do ar: {models.get(a.fallback)?.label ?? a.fallback}</div>}
        </div>
      )}
    </div>
  );
}

export function AgentsView({ projectId }: { projectId: string }) {
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [guide, setGuide] = useState("");
  const [guideSaved, setGuideSaved] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const lastGuide = useRef("");
  const [dlgRule, setDlgRule] = useState<boolean | null>(null);
  const [dlgText, setDlgText] = useState("");
  const [showDlg, setShowDlg] = useState(false);
  const [usage, setUsage] = useState<{ totalUsd: number; byAgent: Usage[] } | null>(null);

  async function load() {
    const r = await api.get<{ agents: Agent[]; models: ModelInfo[]; styleGuide: string; dialogueRule?: boolean; dialogueRuleText?: string }>(`/projects/${projectId}/agents`);
    setAgents(r.agents); setModels(r.models); setGuide(r.styleGuide); lastGuide.current = r.styleGuide;
    setDlgRule(r.dialogueRule ?? true); setDlgText(r.dialogueRuleText ?? "");
  }
  useEffect(() => { load().catch((e) => setErr(String(e?.message ?? e))); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api.get<{ totalUsd: number; byAgent: Usage[] }>(`/projects/${projectId}/ai-usage`).then(setUsage).catch(() => setUsage(null)); }, [projectId]);
  const usageMap = useMemo(() => new Map((usage?.byAgent ?? []).map((u) => [u.agent_key, u])), [usage]);

  const modelMap = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);

  async function change(key: string, patch: AgentPatch) {
    setErr(null);
    try {
      await api.put(`/projects/${projectId}/agents/${key}`, patch);
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }
  async function saveGuide() {
    if (guide === lastGuide.current) return;
    await api.put(`/projects/${projectId}/style-guide`, { text: guide });
    lastGuide.current = guide;
    setGuideSaved(new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }));
  }

  return (
    <div className="agents-view">
      <div className="agents-inner">
        <h2><IconRobot size={22} /> Agentes e modelos</h2>
        <p className="muted">Cada agente cuida de uma parte do trabalho e usa o modelo de IA mais indicado para ela (via OpenRouter).
          Os padrões já vêm escolhidos por qualidade; troque quando quiser. Os agentes entram em operação conforme as próximas fases ficam prontas.</p>
        {usage && <p className="agents-spend">Gasto com os agentes neste mundo nos últimos 30 dias: <b>{usd(usage.totalUsd)}</b></p>}
        {err && <div className="agents-err">{err}</div>}

        <ProviderCard projectId={projectId} />

        <section className="agents-guide">
          <h3>Guia de Estilo do mundo</h3>
          <p className="muted">Todos os agentes seguem estas regras: narrador, tempo verbal, como marcar diálogos, palavras proibidas, glossário…</p>
          <textarea rows={6} value={guide} onChange={(e) => setGuide(e.target.value)} onBlur={() => void saveGuide()}
            placeholder={"ex.:\n- Narrador em 3ª pessoa limitada, no passado.\n- Diálogos com travessão (—), sem aspas.\n- Evitar: \"de repente\", \"um arrepio percorreu\".\n- Magia nunca é explicada em termos científicos."} />
          {guideSaved && <div className="muted" style={{ fontSize: 12 }}>salvo às {guideSaved}</div>}
        </section>

        {dlgRule !== null && (
          <section className="agents-guide agents-rule">
            <label className="agents-rule-head">
              <input type="checkbox" checked={dlgRule} onChange={async (e) => {
                const v = e.target.checked; setDlgRule(v);
                try { await api.put(`/projects/${projectId}/dialogue-rule`, { enabled: v }); } catch (er) { setDlgRule(!v); setErr(String((er as Error)?.message ?? er)); }
              }} />
              <span><b>Diálogos sem eco</b> <span className="muted">— evita trocas mecânicas em que a resposta só confirma, repete ou completa a fala anterior</span></span>
            </label>
            <p className="muted">Entra na IA na seleção, no Escritor, no Editor-chefe e no revisor de Diálogo (que também recebe a lista de ecos que um programa encontra no texto). Não entra em "Corrigir português".</p>
            <button className="agents-rule-toggle" onClick={() => setShowDlg((x) => !x)}>{showDlg ? "Esconder" : "Ver"} o texto da regra</button>
            {showDlg && <pre className="agents-rule-text">{dlgText}</pre>}
          </section>
        )}

        <RulesCard projectId={projectId} />
        <WorldVocabCard projectId={projectId} />
        <BannedCard projectId={projectId} />
        <SamplesCard projectId={projectId} />

        {!agents && !err && <p className="muted">Carregando…</p>}
        {agents && GROUPS.map((g) => (
          <section key={g.key} className="agents-group">
            <h3>{g.title}</h3>
            <p className="muted">{g.hint}</p>
            <div className="agents-grid">
              {agents.filter((a) => a.group === g.key).map((a) => <AgentCard key={`${a.key}:${a.model}`} a={a} models={modelMap} usage={usageMap.get(a.key)} onChange={change} />)}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
