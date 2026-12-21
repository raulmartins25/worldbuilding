// Reconhecimento automático de nomes de fichas (título + apelidos) no texto do manuscrito.
// Não altera o documento: só decora os trechos (sublinhado) com o id da ficha.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";

export interface NameEntry {
  id: string; title: string; type: string; aliases: string[];
  summary?: string | null; status?: string; importance?: number; metadata?: Record<string, unknown>;
}

export interface Matcher {
  re: RegExp | null;
  byName: Map<string, string>;   // nome em minúsculas → id da ficha
  capital: Map<string, boolean>; // nome começa com maiúscula? (então o texto também precisa começar)
}

const lower = (s: string) => s.toLocaleLowerCase("pt-BR");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
const startsUpper = (s: string) => /^\p{Lu}/u.test(s);

export function buildMatcher(entries: NameEntry[]): Matcher {
  const byName = new Map<string, string>();
  const capital = new Map<string, boolean>();
  // títulos primeiro (têm prioridade sobre apelidos iguais de outra ficha)
  for (const pass of ["title", "alias"] as const) {
    for (const e of entries) {
      const names = pass === "title" ? [e.title] : e.aliases ?? [];
      for (const raw of names) {
        const n = raw.trim().replace(/\s+/g, " ");
        if (n.length < 2) continue;
        const k = lower(n);
        if (byName.has(k)) continue;
        byName.set(k, e.id);
        capital.set(k, startsUpper(n));
      }
    }
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const re = names.length
    ? new RegExp(`(?<![\\p{L}\\p{N}_])(?:${names.map(esc).join("|")})(?![\\p{L}\\p{N}_])`, "giu")
    : null;
  return { re, byName, capital };
}

function decorateBlock(node: PMNode, pos: number, m: Matcher): Decoration[] {
  if (!m.re) return [];
  let text = "";
  node.forEach((child) => { text += child.isText ? child.text ?? "" : "\uFFFC"; });
  const out: Decoration[] = [];
  m.re.lastIndex = 0;
  let r: RegExpExecArray | null;
  while ((r = m.re.exec(text))) {
    const s = r[0];
    const k = lower(s.replace(/\s+/g, " "));
    const id = m.byName.get(k);
    if (!id) continue;
    if (m.capital.get(k) && !startsUpper(s)) continue; // "Rosa" (nome) ≠ "rosa" (flor)
    const from = pos + 1 + r.index;
    out.push(Decoration.inline(from, from + s.length, { class: "entity-link", "data-entry-id": id }, { id }));
  }
  return out;
}

function decorateDoc(doc: PMNode, m: Matcher): DecorationSet {
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) { decos.push(...decorateBlock(node, pos, m)); return false; }
    return true;
  });
  return DecorationSet.create(doc, decos);
}

export const entityLinksKey = new PluginKey<DecorationSet>("entityLinks");

// ids das fichas citadas no documento → quantas vezes
export function citedEntities(state: EditorState): Map<string, number> {
  const set = entityLinksKey.getState(state);
  const counts = new Map<string, number>();
  set?.find().forEach((d) => {
    const id = (d.spec as { id?: string }).id;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  });
  return counts;
}

export const EntityLinks = Extension.create<{ getMatcher: () => Matcher }>({
  name: "entityLinks",
  addOptions() {
    return { getMatcher: () => ({ re: null, byName: new Map(), capital: new Map() }) };
  },
  addProseMirrorPlugins() {
    const getMatcher = () => this.options.getMatcher();
    return [
      new Plugin<DecorationSet>({
        key: entityLinksKey,
        state: {
          init: (_, state) => decorateDoc(state.doc, getMatcher()),
          apply: (tr: Transaction, old: DecorationSet) => {
            if (tr.getMeta(entityLinksKey)?.refresh) return decorateDoc(tr.doc, getMatcher());
            if (!tr.docChanged) return old;
            // redecora só os blocos tocados pela transação
            let set = old.map(tr.mapping, tr.doc);
            const m = getMatcher();
            tr.steps.forEach((step, i) => {
              const rest = tr.mapping.slice(i + 1);
              step.getMap().forEach((_os, _oe, ns, ne) => {
                const from = Math.max(0, Math.min(tr.doc.content.size, rest.map(ns, -1)));
                const to = Math.max(from, Math.min(tr.doc.content.size, rest.map(ne, 1)));
                tr.doc.nodesBetween(from, to, (node, pos) => {
                  if (!node.isTextblock) return true;
                  set = set.remove(set.find(pos, pos + node.nodeSize));
                  set = set.add(tr.doc, decorateBlock(node, pos, m));
                  return false;
                });
              });
            });
            return set;
          },
        },
        props: { decorations: (state) => entityLinksKey.getState(state) },
      }),
    ];
  },
});

// nomes próprios no texto que ainda não têm ficha (maiúscula fora do início de frase, 2+ ocorrências)
const STOP = new Set(["Eu", "Ele", "Ela", "Eles", "Elas", "Nós", "Você", "Vocês", "Senhor", "Senhora", "Deus", "Deuses", "Não", "Sim", "Mas", "Que", "Quando", "Onde", "Como", "Por", "Para", "Então", "Depois", "Antes", "Aqui", "Ali", "Lá", "Isso", "Aquilo", "Este", "Esta", "Esse", "Essa", "Rei", "Rainha", "Príncipe", "Princesa", "Lorde", "Lady", "Sir", "Mestre"]);
export function unknownNames(text: string, m: Matcher): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  const re = /(^|[^.!?…:;—\-–"“«\n\s])(\s+)(\p{Lu}[\p{L}'’-]+(?:\s+(?:de|da|do|dos|das|del|von|van)?\s*\p{Lu}[\p{L}'’-]+)*)/gu;
  let r: RegExpExecArray | null;
  while ((r = re.exec(text))) {
    const name = r[3].replace(/\s+/g, " ").trim();
    const first = name.split(" ")[0];
    if (STOP.has(first) || name.length < 3) continue;
    if (m.byName.has(lower(name))) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()].filter(([, c]) => c >= 2).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 12);
}
