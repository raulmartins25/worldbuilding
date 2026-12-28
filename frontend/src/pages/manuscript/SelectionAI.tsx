// IA na seleção: menu de ações sobre o trecho selecionado, marcação do trecho enquanto a IA trabalha
// e painel com as sugestões para substituir, inserir ou copiar.
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { Fragment, Slice } from "@tiptap/pm/model";
import {
  IconSparkles, IconX, IconCopy, IconCheck, IconRefresh, IconArrowBarToDown, IconReplace, IconChevronDown,
  IconSend, IconAlertTriangle, IconLoader2, IconMessagePlus, IconQuote,
} from "@tabler/icons-react";
import { api, ApiError } from "../../lib/api";
import { countWords, fmt } from "../../lib/manuscript";

// ── trecho-alvo: fica marcado (e acompanha edições em outros lugares) enquanto o painel está aberto ──
type Target = { from: number; to: number } | null;
export const aiTargetKey = new PluginKey<Target>("aiTarget");

export const AiTarget = Extension.create({
  name: "aiTarget",
  addProseMirrorPlugins() {
    return [new Plugin<Target>({
      key: aiTargetKey,
      state: {
        init: () => null,
        apply(tr, v) {
          const m = tr.getMeta(aiTargetKey) as Target | undefined;
          if (m !== undefined) return m;
          if (!v || !tr.docChanged) return v;
          const from = tr.mapping.map(v.from, v.from === v.to ? -1 : 1);
          const to = tr.mapping.map(v.to, -1);
          return to >= from ? { from, to } : null;
        },
      },
      props: {
        decorations(state) {
          const v = aiTargetKey.getState(state);
          if (!v) return null;
          if (v.from === v.to) {
            return DecorationSet.create(state.doc, [Decoration.widget(v.from, () => {
              const s = document.createElement("span"); s.className = "ai-caret"; return s;
            }, { side: -1 })]);
          }
          return DecorationSet.create(state.doc, [Decoration.inline(v.from, v.to, { class: "ai-target" })]);
        },
      },
    })];
  },
});

export type AiAction = "rewrite" | "expand" | "shorten" | "variants" | "fix" | "sensory" | "dialogue" | "custom" | "continue";

export const MAIN_ACTIONS: { key: AiAction; label: string }[] = [
  { key: "rewrite", label: "Reescrever" },
  { key: "expand", label: "Expandir" },
  { key: "shorten", label: "Encurtar" },
  { key: "variants", label: "3 versões" },
];
export const MORE_ACTIONS: { key: AiAction; label: string; hint: string }[] = [
  { key: "fix", label: "Corrigir português", hint: "só ortografia, gramática e pontuação" },
  { key: "sensory", label: "Mais vívido", hint: "sentidos e imagens concretas" },
  { key: "dialogue", label: "Melhorar diálogo", hint: "voz de cada personagem, travessão" },
];

interface AiResponse {
  action: AiAction; label: string; suggestions: string[]; model: string; modelLabel: string; usedFallback: boolean;
  costUsd: number; ms: number; context: string[];
}

export interface AiJob {
  id: number; action: AiAction; label: string; original: string; instruction?: string;
  loading: boolean; error?: string; result?: AiResponse;
}

const ERR: Record<string, string> = {
  ai_not_configured: "A chave do OpenRouter não está configurada no servidor.",
  agent_disabled: "O agente “IA na seleção” está desligado na página Agentes.",
};
function friendly(e: unknown) {
  const m = e instanceof ApiError ? e.message : (e as Error)?.message ?? "erro";
  if (ERR[m]) return ERR[m];
  if (m.startsWith("ai_failed")) return `A IA não respondeu (${m.replace(/^ai_failed:\s*/, "").slice(0, 160)}). Tente de novo ou troque o modelo em Agentes.`;
  return m;
}

const LABELS: Record<AiAction, string> = {
  rewrite: "Reescrever", expand: "Expandir", shorten: "Encurtar", variants: "3 versões", fix: "Corrigir português",
  sensory: "Mais vívido", dialogue: "Melhorar diálogo", custom: "Pedido livre", continue: "Continuar daqui",
};

// ── texto → parágrafos do editor ──
function paragraphs(editor: Editor, text: string) {
  const { schema } = editor.state;
  const parts = text.split(/\n+/).map((t) => t.trim()).filter(Boolean);
  return parts.map((p) => schema.nodes.paragraph.create(null, schema.text(p)));
}

/** Substitui o trecho-alvo; o primeiro e o último parágrafo se fundem com o texto em volta. */
function replaceTarget(editor: Editor, text: string): boolean {
  const t = aiTargetKey.getState(editor.state);
  if (!t) return false;
  const nodes = paragraphs(editor, text);
  if (!nodes.length) return false;
  const tr = editor.state.tr.replace(t.from, t.to, new Slice(Fragment.from(nodes), 1, 1));
  tr.setMeta(aiTargetKey, null).scrollIntoView();
  editor.view.dispatch(tr);
  editor.commands.focus();
  return true;
}

/** Insere como parágrafos novos depois do parágrafo onde o trecho termina (ou no cursor, em "continuar"). */
function insertAfterTarget(editor: Editor, text: string): boolean {
  const t = aiTargetKey.getState(editor.state);
  if (!t) return false;
  const nodes = paragraphs(editor, text);
  if (!nodes.length) return false;
  const $to = editor.state.doc.resolve(t.to);
  const parent = $to.parent;
  let tr;
  if (parent.isTextblock && parent.content.size === 0) {
    tr = editor.state.tr.replace(t.to, t.to, new Slice(Fragment.from(nodes), 1, 1)); // parágrafo vazio: escreve nele
  } else {
    const at = parent.isTextblock ? $to.after() : t.to;
    tr = editor.state.tr.insert(at, Fragment.from(nodes));
  }
  tr.setMeta(aiTargetKey, null).scrollIntoView();
  editor.view.dispatch(tr);
  editor.commands.focus();
  return true;
}

export function clearTarget(editor: Editor | null) {
  if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(aiTargetKey, null));
}

export function targetText(state: EditorState) {
  const t = aiTargetKey.getState(state);
  return t ? state.doc.textBetween(t.from, t.to, "\n\n") : null;
}

/** Hook que guarda o trabalho atual da IA e conversa com a API. */
export function useSelectionAI(editor: Editor | null, projectId: string, nodeId: string) {
  const [job, setJob] = useState<AiJob | null>(null);
  const seq = useRef(0);
  const nodeRef = useRef(nodeId);

  // trocou de capítulo → descarta
  useEffect(() => { nodeRef.current = nodeId; seq.current++; setJob(null); }, [nodeId]);

  async function call(action: AiAction, instruction: string | undefined, original: string, from: number, to: number) {
    if (!editor) return;
    const { doc } = editor.state;
    const before = doc.textBetween(0, from, "\n\n").slice(-6000);
    const after = doc.textBetween(to, doc.content.size, "\n\n").slice(0, 2500);
    const id = ++seq.current;
    setJob({ id, action, label: instruction ? `“${instruction.slice(0, 60)}”` : LABELS[action], original, instruction, loading: true });
    try {
      const r = await api.post<AiResponse>(`/projects/${projectId}/assist/selection`, {
        action, nodeId: nodeRef.current, text: action === "continue" ? "" : original, before, after, instruction,
      });
      if (seq.current === id) setJob((j) => (j && j.id === id ? { ...j, loading: false, result: r } : j));
    } catch (e) {
      if (seq.current === id) setJob((j) => (j && j.id === id ? { ...j, loading: false, error: friendly(e) } : j));
    }
  }

  function start(action: AiAction, instruction?: string) {
    if (!editor) return;
    const { from, to, empty } = editor.state.selection;
    const isContinue = action === "continue" || empty;
    const act: AiAction = isContinue ? "continue" : action;
    const original = isContinue ? "" : editor.state.doc.textBetween(from, to, "\n\n");
    if (!isContinue && !original.trim()) return;
    const pos = isContinue ? to : from;
    // marca o trecho e recolhe a seleção (a bolha some e o trecho fica destacado enquanto a IA trabalha)
    const tr = editor.state.tr.setMeta(aiTargetKey, { from: pos, to });
    if (!isContinue) tr.setSelection(TextSelection.create(tr.doc, to));
    editor.view.dispatch(tr);
    void call(act, instruction, original, pos, to);
  }

  function retry() {
    if (!editor || !job) return;
    const t = aiTargetKey.getState(editor.state);
    if (!t) { setJob({ ...job, loading: false, error: "O trecho marcado foi apagado. Selecione de novo." }); return; }
    const original = job.action === "continue" ? "" : editor.state.doc.textBetween(t.from, t.to, "\n\n");
    void call(job.action, job.instruction, original, t.from, t.to);
  }

  function close() { seq.current++; setJob(null); clearTarget(editor); }

  return { job, start, retry, close };
}

// ── menu de ações (bolha sobre a seleção e botão da barra) ──
export function AiActions({ onRun, compact, hasSelection, onNote, startNoting, onNoteClose, onSample }: {
  onRun: (a: AiAction, instruction?: string) => void; compact?: boolean; hasSelection: boolean;
  /** "Comentar": comentário no trecho selecionado (estilo Google Docs); analyze = já pede a resposta da IA */
  onNote?: (note: string, analyze: boolean) => Promise<boolean>;
  /** abre direto na caixa de comentário (celular) e avisa quando ela fecha */
  startNoting?: boolean; onNoteClose?: () => void;
  /** "Guardar como trecho-modelo" (no menu Mais) */
  onSample?: (why: string, sceneType: string) => Promise<void>;
}) {
  const [sampling, setSampling] = useState(false);
  const [why, setWhy] = useState("");
  const [sceneType, setSceneType] = useState("geral");
  const [sampleMsg, setSampleMsg] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [ask, setAsk] = useState("");
  const [noting, setNotingRaw] = useState(!!startNoting);
  const setNoting = (v: boolean) => { setNotingRaw(v); if (!v) onNoteClose?.(); };
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const send = () => { const q = ask.trim(); if (q) { onRun("custom", q); setAsk(""); setMore(false); } };
  const saveNote = async (analyze: boolean) => {
    const t = note.trim();
    if (!t || !onNote || saving) return;
    setSaving(true);
    try { if (await onNote(t, analyze)) { setNote(""); setNoting(false); } } finally { setSaving(false); }
  };
  if (hasSelection && sampling && onSample) {
    const go = async () => {
      setSaving(true); setSampleMsg(null);
      try { await onSample(why.trim(), sceneType); setSampleMsg("Guardado. A IA de escrita passa a usar este trecho como exemplo."); setWhy(""); window.setTimeout(() => { setSampling(false); setSampleMsg(null); }, 1600); }
      catch (e) { setSampleMsg(e instanceof Error ? e.message : String(e)); } finally { setSaving(false); }
    };
    return (
      <div className={`ai-actions ai-note${compact ? " compact" : ""}`}>
        <div className="ai-note-label"><IconQuote size={14} /> Guardar como trecho-modelo</div>
        <select value={sceneType} onChange={(e) => setSceneType(e.target.value)} disabled={saving}>
          {[["geral", "Geral"], ["dialogo", "Diálogo"], ["acao", "Ação"], ["introspeccao", "Introspecção"], ["ambiente", "Ambiente"], ["tensao", "Tensão"]].map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <textarea autoFocus rows={2} value={why} maxLength={600} disabled={saving} placeholder="O que a IA deve imitar aqui? (ex.: subtexto nas falas, ritmo curto na ação)"
          onChange={(e) => setWhy(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setSampling(false); }} />
        {sampleMsg && <div className="ai-note-msg">{sampleMsg}</div>}
        <div className="ai-note-btns">
          <button className="ai-act" disabled={saving} onMouseDown={(e) => { e.preventDefault(); setSampling(false); }}>Cancelar</button>
          <span className="grow" />
          <button className="ai-act primary" disabled={saving} onMouseDown={(e) => { e.preventDefault(); void go(); }}>Guardar</button>
        </div>
      </div>
    );
  }
  if (hasSelection && noting && onNote) {
    return (
      <div className={`ai-actions ai-note${compact ? " compact" : ""}`}>
        <textarea autoFocus value={note} rows={3} maxLength={2000} disabled={saving}
          placeholder="Adicione um comentário… (o que incomoda, o que você quer aqui, uma dúvida)"
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); setNoting(false); }
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void saveNote(false); }
          }} />
        <div className="ai-note-btns">
          <button className="ai-act" disabled={saving} onMouseDown={(e) => { e.preventDefault(); setNoting(false); }}>Cancelar</button>
          <span className="grow" />
          <button className="ai-act" disabled={!note.trim() || saving} onMouseDown={(e) => { e.preventDefault(); void saveNote(true); }} title="Comenta e já pede a resposta da IA">
            <IconSparkles size={14} /> Comentar e analisar
          </button>
          <button className="ai-act primary" disabled={!note.trim() || saving} onMouseDown={(e) => { e.preventDefault(); void saveNote(false); }} title="Comentar (Ctrl+Enter)">Comentar</button>
        </div>
      </div>
    );
  }
  if (!hasSelection) {
    return (
      <div className="ai-actions">
        <button className="ai-act primary" onMouseDown={(e) => { e.preventDefault(); onRun("continue"); }}>
          <IconSparkles size={15} /> Continuar daqui
        </button>
        <span className="ai-hint">Ou selecione um trecho para reescrever, expandir, encurtar…</span>
      </div>
    );
  }
  return (
    <div className={`ai-actions${compact ? " compact" : ""}`}>
      <span className="ai-badge"><IconSparkles size={14} /></span>
      {MAIN_ACTIONS.map((a) => (
        <button key={a.key} className="ai-act" onMouseDown={(e) => { e.preventDefault(); onRun(a.key); }}>{a.label}</button>
      ))}
      <button className={`ai-act${more ? " on" : ""}`} onMouseDown={(e) => { e.preventDefault(); setMore((v) => !v); }}>
        Mais <IconChevronDown size={13} />
      </button>
      {onNote && (
        <button className="ai-act ai-act-note" onMouseDown={(e) => { e.preventDefault(); setMore(false); setNoting(true); }} title="Comentar este trecho (a IA pode analisar e propor soluções)">
          <IconMessagePlus size={14} /> Comentar
        </button>
      )}
      {more && (
        <div className="ai-more">
          {MORE_ACTIONS.map((a) => (
            <button key={a.key} className="ai-more-item" onMouseDown={(e) => { e.preventDefault(); onRun(a.key); setMore(false); }}>
              <b>{a.label}</b><span>{a.hint}</span>
            </button>
          ))}
          {onSample && (
            <button className="ai-more-item" onMouseDown={(e) => { e.preventDefault(); setMore(false); setSampling(true); }}>
              <b>Guardar como trecho-modelo</b><span>exemplo da voz do livro para a IA imitar</span>
            </button>
          )}
          <div className="ai-ask">
            <input value={ask} placeholder="Peça outra coisa… (ex.: deixe a Zara mais irônica)" maxLength={1500}
              onChange={(e) => setAsk(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); send(); } if (e.key === "Escape") setMore(false); }} />
            <button className="ai-act primary" disabled={!ask.trim()} onMouseDown={(e) => { e.preventDefault(); send(); }} aria-label="Enviar pedido">
              <IconSend size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const usd = (v: number) => (v < 0.01 ? `US$ ${v.toFixed(4).replace(".", ",")}` : `US$ ${v.toFixed(2).replace(".", ",")}`);

// ── painel de resultado ──
export function AiPanel({ editor, job, onRetry, onClose }: { editor: Editor; job: AiJob; onRetry: () => void; onClose: () => void }) {
  const [copied, setCopied] = useState<number | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const isContinue = job.action === "continue";

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  useEffect(() => setWarn(null), [job.id]);

  const changed = () => !isContinue && targetText(editor.state) !== job.original;

  const apply = (text: string, mode: "replace" | "insert") => {
    if (mode === "replace" && changed() && !warn) {
      setWarn("O trecho marcado foi editado enquanto a IA trabalhava. Clique de novo em Substituir para trocar mesmo assim, ou use Inserir depois.");
      return;
    }
    const ok = mode === "replace" ? replaceTarget(editor, text) : insertAfterTarget(editor, text);
    if (!ok) { setWarn("O trecho marcado não existe mais. Selecione de novo."); return; }
    onClose();
  };
  const copy = async (text: string, i: number) => {
    try { await navigator.clipboard.writeText(text); setCopied(i); window.setTimeout(() => setCopied(null), 1500); } catch { /* sem permissão */ }
  };

  const r = job.result;
  const origWords = countWords(job.original);
  return (
    <div className="ai-panel" role="dialog" aria-label="Sugestões da IA">
      <div className="ai-panel-head">
        <IconSparkles size={16} className="ai-panel-icon" />
        <b>{job.label}</b>
        {r && <span className="muted ai-model">{r.modelLabel}{r.usedFallback ? " (reserva)" : ""}</span>}
        <span className="grow" />
        <button className="ms-tool" onClick={onClose} title="Fechar (Esc)" aria-label="Fechar"><IconX size={16} /></button>
      </div>

      {job.loading && (
        <div className="ai-loading"><IconLoader2 size={18} className="spin" /> {isContinue ? "Escrevendo a continuação…" : "Trabalhando no trecho…"} <span className="muted">pode levar alguns segundos</span></div>
      )}
      {job.error && (
        <div className="ai-error"><IconAlertTriangle size={16} /> <span>{job.error}</span>
          <button className="ai-act" onClick={onRetry}><IconRefresh size={14} /> Tentar de novo</button>
        </div>
      )}
      {warn && <div className="ai-warn"><IconAlertTriangle size={15} /> {warn}</div>}

      {r && (
        <div className="ai-sugs">
          {r.suggestions.map((s, i) => (
            <div key={i} className="ai-sug">
              {r.suggestions.length > 1 && <div className="ai-sug-n">Versão {i + 1}</div>}
              <div className="ai-sug-text">{s}</div>
              <div className="ai-sug-foot">
                <span className="muted ai-sug-words">
                  {isContinue ? `${fmt(countWords(s))} palavras` : `${fmt(origWords)} → ${fmt(countWords(s))} palavras`}
                </span>
                <span className="grow" />
                <button className="ai-act" onClick={() => void copy(s, i)} title="Copiar">
                  {copied === i ? <IconCheck size={14} /> : <IconCopy size={14} />} {copied === i ? "Copiado" : "Copiar"}
                </button>
                {!isContinue && (
                  <button className="ai-act" onClick={() => apply(s, "insert")} title="Mantém o original e põe a sugestão logo abaixo">
                    <IconArrowBarToDown size={14} /> Inserir depois
                  </button>
                )}
                <button className="ai-act primary" onClick={() => apply(s, isContinue ? "insert" : "replace")}>
                  {isContinue ? <><IconArrowBarToDown size={14} /> Inserir no texto</> : <><IconReplace size={14} /> Substituir</>}
                </button>
              </div>
            </div>
          ))}
          <div className="ai-panel-foot muted">
            {r.context.length > 0 && <span title={r.context.join(", ")}>Fichas usadas: {r.context.slice(0, 6).join(", ")}{r.context.length > 6 ? ` +${r.context.length - 6}` : ""}</span>}
            <span className="grow" />
            <span>{usd(r.costUsd)} · {(r.ms / 1000).toFixed(1).replace(".", ",")} s</span>
            <button className="ai-act" onClick={onRetry}><IconRefresh size={14} /> Outra sugestão</button>
          </div>
        </div>
      )}
    </div>
  );
}
