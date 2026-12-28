// Sala de Revisão no editor: tipos, cores dos agentes e marcação dos trechos comentados no texto.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";

export type Severity = "baixa" | "media" | "alta";
export type CommentStatus = "open" | "applied" | "dismissed" | "resolved";

export interface ReviewComment {
  id: string; runId: string; agent: string; severity: Severity; category: string | null;
  quote: string | null; message: string; suggestion: string | null; anchored: boolean; position: number; status: CommentStatus;
  noteId?: string | null;
}
export interface ReviewAgentState {
  key: string; status: "pending" | "running" | "done" | "failed"; model?: string; count?: number;
  costUsd?: number; ms?: number; error?: string; fallback?: boolean;
}
export interface ReviewRun {
  id: string; status: "running" | "done" | "failed"; agents: ReviewAgentState[]; wordCount: number;
  costUsd: number; createdAt: string; finishedAt: string | null;
}

export const AGENT_META: Record<string, { label: string; color: string }> = {
  vocabulary: { label: "Vocabulário do mundo", color: "#0f766e" },
  continuity: { label: "Continuidade", color: "#c0392b" },
  world_rules: { label: "Regras do mundo", color: "#8e44ad" },
  dialogue: { label: "Diálogo", color: "#d35400" },
  prose: { label: "Prosa", color: "#2c6fbb" },
  structure: { label: "Estrutura", color: "#0f6e56" },
  grammar: { label: "Gramática", color: "#4b5563" },
  repetition: { label: "Repetição", color: "#a16207" },
  critic: { label: "Leitor crítico", color: "#be185d" },
  notes: { label: "Suas notas", color: "#0e7490" },
};
export const SEVERITY_LABEL: Record<Severity, string> = { alta: "importante", media: "atenção", baixa: "sugestão" };

// ── achar um trecho no documento (tolerante a aspas, travessões e espaços) ──
const CANON: Record<string, string> = { "“": '"', "”": '"', "„": '"', "«": '"', "»": '"', "‘": "'", "’": "'", "‚": "'", "–": "—", "‒": "—", "―": "—", "\u00a0": " " };
function normMap(s: string) {
  let out = ""; const map: number[] = []; let sp = false;
  for (let i = 0; i < s.length; i++) {
    let c = CANON[s[i]] ?? s[i];
    if (/\s/.test(c)) { if (sp) continue; c = " "; sp = true; } else sp = false;
    const l = c.toLocaleLowerCase("pt-BR");
    out += l.length === 1 ? l : c; map.push(i);
  }
  return { out, map };
}

interface DocIndex { text: string; segs: { off: number; pos: number; len: number }[]; norm?: ReturnType<typeof normMap>; }

export function indexDoc(doc: PMNode): DocIndex {
  let text = ""; let first = true;
  const segs: DocIndex["segs"] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (!first) text += "\n";
    first = false;
    node.forEach((child, offset) => {
      if (child.isText) { segs.push({ off: text.length, pos: pos + 1 + offset, len: child.text!.length }); text += child.text; }
      else text += "\uFFFC";
    });
    return false;
  });
  return { text, segs };
}

function offToPos(ix: DocIndex, off: number): number | null {
  for (const s of ix.segs) if (off >= s.off && off <= s.off + s.len) return s.pos + (off - s.off);
  return null;
}

/** Posição do editor → deslocamento no texto indexado (para lembrar qual ocorrência de um trecho repetido). */
export function posToOffset(ix: DocIndex, pos: number): number {
  for (const s of ix.segs) if (pos >= s.pos && pos <= s.pos + s.len) return s.off + (pos - s.pos);
  return 0;
}

/** Acha o trecho no documento. Com "near", entre várias ocorrências iguais escolhe a mais perto dessa posição. */
export function findQuote(ix: DocIndex, quote: string | null, near?: number): { from: number; to: number } | null {
  if (!quote || quote.trim().length < 2) return null;
  let start = ix.text.indexOf(quote);
  if (start >= 0 && near != null && near < 1_000_000_000) {
    for (let i = ix.text.indexOf(quote, start + 1); i >= 0; i = ix.text.indexOf(quote, i + 1)) {
      if (Math.abs(i - near) < Math.abs(start - near)) start = i;
    }
  }
  let end = start + quote.length;
  if (start < 0) {
    ix.norm ??= normMap(ix.text);
    const q = normMap(quote.trim()).out;
    const i = ix.norm.out.indexOf(q);
    if (i < 0) return null;
    start = ix.norm.map[i]; end = ix.norm.map[i + q.length - 1] + 1;
  }
  const from = offToPos(ix, start), to = offToPos(ix, end);
  return from != null && to != null && to > from ? { from, to } : null;
}

// ── marcas no editor ──
export const reviewKey = new PluginKey<DecorationSet>("reviewMarks");

function build(doc: PMNode, comments: ReviewComment[], active: string | null) {
  const open = comments.filter((c) => c.status === "open" && c.quote);
  if (!open.length) return DecorationSet.empty;
  const ix = indexDoc(doc);
  const decos: Decoration[] = [];
  for (const c of open) {
    const r = findQuote(ix, c.quote, c.position);
    if (!r) continue;
    decos.push(Decoration.inline(r.from, r.to, {
      class: `rv-mark rv-${c.severity}${c.id === active ? " rv-active" : ""}`, "data-comment-id": c.id,
    }, { id: c.id }));
  }
  return DecorationSet.create(doc, decos);
}

export const ReviewMarks = Extension.create<{ getComments: () => ReviewComment[]; getActive: () => string | null }>({
  name: "reviewMarks",
  addOptions() { return { getComments: () => [], getActive: () => null }; },
  addProseMirrorPlugins() {
    const o = this.options;
    return [new Plugin<DecorationSet>({
      key: reviewKey,
      state: {
        init: (_, state) => build(state.doc, o.getComments(), o.getActive()),
        apply(tr, set) {
          if (tr.getMeta(reviewKey)) return build(tr.doc, o.getComments(), o.getActive());
          return tr.docChanged ? set.map(tr.mapping, tr.doc) : set;
        },
      },
      props: { decorations(state) { return reviewKey.getState(state); } },
    })];
  },
});
