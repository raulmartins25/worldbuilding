// Sublinha no editor as expressões banidas do livro (sem IA: só procura o texto).
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";

export interface BannedRule { term: string; isRegex: boolean; hint: string; severity: "avisar" | "bloquear"; active: boolean; }
export const bannedKey = new PluginKey<DecorationSet>("bannedMarks");

/** Expressão simples: palavra inteira, aceitando o plural ("carro" pega "carros", não "carroça") — igual ao servidor. */
function plainPattern(term: string) {
  const esc = term.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return `(?<![\\p{L}\\p{N}])${esc}(?:s|es)?(?![\\p{L}\\p{N}])`;
}

function compile(rules: BannedRule[]) {
  const out: { re: RegExp; rule: BannedRule }[] = [];
  for (const r of rules) {
    if (!r.active) continue;
    try { out.push({ re: new RegExp(r.isRegex ? r.term : plainPattern(r.term), "giu"), rule: r }); } catch { /* padrão inválido */ }
  }
  return out;
}

export function findBanned(doc: PMNode, rules: BannedRule[]) {
  const res = compile(rules);
  const hits: { from: number; to: number; rule: BannedRule }[] = [];
  if (!res.length) return hits;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const text = node.textContent;
    // textContent ignora nós que não são texto; mapeia o deslocamento para a posição do documento
    const offs: number[] = []; let acc = 0;
    node.forEach((child, offset) => { if (child.isText) { for (let i = 0; i < child.text!.length; i++) offs[acc + i] = pos + 1 + offset + i; acc += child.text!.length; } });
    offs[acc] = (offs[acc - 1] ?? pos) + 1;
    for (const { re, rule } of res) {
      re.lastIndex = 0;
      for (const m of text.matchAll(re)) {
        if (!m[0]) continue;
        const a = offs[m.index ?? 0], b = offs[(m.index ?? 0) + m[0].length - 1];
        if (a != null && b != null) hits.push({ from: a, to: b + 1, rule });
      }
    }
    return false;
  });
  return hits;
}

function build(doc: PMNode, rules: BannedRule[]) {
  return DecorationSet.create(doc, findBanned(doc, rules).map((h) => Decoration.inline(h.from, h.to, {
    class: `bn-mark bn-${h.rule.severity}`,
    title: `Expressão banida neste livro${h.rule.hint ? `: ${h.rule.hint}` : ""}`,
  })));
}

export const BannedMarks = Extension.create<{ getRules: () => BannedRule[] }>({
  name: "bannedMarks",
  addOptions() { return { getRules: () => [] }; },
  addProseMirrorPlugins() {
    const get = this.options.getRules;
    return [new Plugin<DecorationSet>({
      key: bannedKey,
      state: {
        init: (_, { doc }) => build(doc, get()),
        apply: (tr, old) => (tr.docChanged || tr.getMeta(bannedKey) ? build(tr.doc, get()) : old),
      },
      props: { decorations(state) { return bannedKey.getState(state); } },
    })];
  },
});
