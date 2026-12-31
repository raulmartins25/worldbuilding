import { voicesFor, voiceLines } from "./voice";
import { mechanicLines, mechanicsFor, RULE_TYPES, senseLines, sensesFor, SENSE_TYPES } from "./world";
// Contexto do mundo para os agentes de escrita: quais fichas aparecem num trecho e o que se sabe delas,
// e onde a cena está no livro (ponto de vista, lugar, quando, resumo, capítulo anterior).
import { sql } from "../db/raw";

interface IdxEntry { id: string; title: string; type: string; aliases: string[]; summary: string | null; status: string; metadata: Record<string, unknown>; }

const lower = (s: string) => s.toLocaleLowerCase("pt-BR");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
const startsUpper = (s: string) => /^\p{Lu}/u.test(s);

/** Fichas citadas no texto (título ou apelido), com quantas vezes aparecem — mesma regra do editor. */
export async function citedEntries(projectId: string, text: string): Promise<{ entry: IdxEntry; count: number }[]> {
  const rows = (await sql`
    SELECT id, title, type::text AS type, aliases, summary, status::text AS status, metadata
    FROM entries WHERE project_id = ${projectId} AND type NOT IN ('chapter', 'scene') AND status <> 'archived'`) as unknown as IdxEntry[];
  const byName = new Map<string, string>();
  const capital = new Map<string, boolean>();
  for (const pass of ["title", "alias"] as const) {
    for (const e of rows) {
      for (const raw of pass === "title" ? [e.title] : e.aliases ?? []) {
        const n = raw.trim().replace(/\s+/g, " ");
        if (n.length < 2) continue;
        const k = lower(n);
        if (byName.has(k)) continue;
        byName.set(k, e.id); capital.set(k, startsUpper(n));
      }
    }
  }
  if (!byName.size || !text.trim()) return [];
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${names.map(esc).join("|")})(?![\\p{L}\\p{N}_])`, "giu");
  const counts = new Map<string, number>();
  for (const m of text.matchAll(re)) {
    const k = lower(m[0].replace(/\s+/g, " "));
    const id = byName.get(k);
    if (!id || (capital.get(k) && !startsUpper(m[0]))) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const byId = new Map(rows.map((e) => [e.id, e]));
  return [...counts.entries()].map(([id, count]) => ({ entry: byId.get(id)!, count })).sort((a, b) => b.count - a.count);
}

const TYPE_PT: Record<string, string> = {
  character: "personagem", location: "lugar", region: "região", faction: "facção", item: "objeto",
  magic_system: "sistema de magia", species: "espécie", creature: "criatura", deity: "divindade",
  religion: "religião", event: "evento", lore: "conhecimento", language: "idioma", note: "nota",
};

/** Texto corrido do corpo da ficha (títulos com "**", itens com "- "). */
export function bodyText(n: unknown): string {
  const walk = (x: any): string => {
    if (!x || typeof x !== "object") return "";
    const kids = () => (Array.isArray(x.content) ? x.content.map(walk).join("") : "");
    switch (x.type) {
      case "text": return String(x.text ?? "");
      case "hardBreak": return "\n";
      case "heading": { const t = kids().trim(); return t ? `**${t}**\n` : ""; }
      case "paragraph": case "codeBlock": { const t = kids().trim(); return t ? `${t}\n` : ""; }
      case "listItem": case "taskItem": { const t = kids().trim(); return t ? `- ${t}\n` : ""; }
      default: return kids();
    }
  };
  return walk(n).replace(/\n{2,}/g, "\n").trim();
}

/** Aviso que acompanha as fichas completas: elas contam o livro inteiro, e quem escreve ou revisa está num ponto dele. */
export const FULL_ENTRY_NOTE =
  "(As fichas trazem a história inteira, inclusive o que ainda vai acontecer, o que só o autor sabe e o que fica para outro livro. Elas servem para você não errar. " +
  "Vale o que já é verdade neste ponto da história e o que o ponto de vista já sabe; o resto não aparece no texto nem como insinuação. " +
  "Se a ficha e o roteiro da cena disserem coisas diferentes, vale o roteiro.)";

const foldTxt = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Fichas de consulta: o campo "usar_quando" da ficha traz palavras separadas por vírgula ("cerco, muralha, batalh*");
 *  se uma delas aparece no texto, a ficha entra, mesmo sem ser citada pelo nome. */
export async function triggeredEntries(projectId: string, text: string): Promise<string[]> {
  const rows = await sql`SELECT id, metadata->>'usar_quando' AS w FROM entries
    WHERE project_id = ${projectId} AND status <> 'archived' AND coalesce(metadata->>'usar_quando', '') <> '' ORDER BY importance DESC, title`;
  const t = foldTxt(text);
  return rows.filter((r) => String(r.w).split(/[,;\n]/).map((x) => foldTxt(x.trim())).filter((x) => x.replace("*", "").length >= 3).some((x) => {
    const open = x.endsWith("*");
    return new RegExp(`(?<![\\p{L}\\p{N}])${esc(open ? x.slice(0, -1) : x)}${open ? "" : "(?:s|es)?(?![\\p{L}\\p{N}])"}`, "u").test(t);
  })).map((r) => r.id as string);
}

const typesOf = (s: unknown) => String(s ?? "").split(/[,;\n]/).map((x) => foldTxt(x.trim())).filter(Boolean);

/** Instruções do autor para um tipo de cena: fichas com o campo "tipo_de_cena" (ex.: "luta") valem para as cenas do roteiro
 *  marcadas com o mesmo tipo. Com mais de uma cena, diz em quais cada instrução vale. */
export async function sceneGuides(projectId: string, scenes: { n: number; tipo?: string | null }[]): Promise<string> {
  if (!scenes.some((s) => typesOf(s.tipo).length)) return "";
  const rows = await sql`SELECT title, body, metadata->>'tipo_de_cena' AS t FROM entries
    WHERE project_id = ${projectId} AND status <> 'archived' AND coalesce(metadata->>'tipo_de_cena', '') <> '' ORDER BY importance DESC, title`;
  return rows.map((r) => {
    const hit = scenes.filter((s) => typesOf(s.tipo).some((x) => typesOf(r.t).includes(x))).map((s) => s.n);
    return hit.length ? `### ${r.title}${scenes.length > 1 ? ` (vale para: cena ${hit.join(", cena ")})` : ""}\n${bodyText(r.body)}` : "";
  }).filter(Boolean).join("\n\n");
}

/** Todos os tipos de cena que têm instrução do autor neste mundo (para o Arquiteto marcar as cenas). */
export async function sceneTypeCatalog(projectId: string): Promise<string> {
  const rows = await sql`SELECT title, body, metadata->>'tipo_de_cena' AS t FROM entries
    WHERE project_id = ${projectId} AND status <> 'archived' AND coalesce(metadata->>'tipo_de_cena', '') <> '' ORDER BY importance DESC, title`;
  return rows.map((r) => `### Tipo "${String(r.t).trim()}" — ${r.title}\n${bodyText(r.body)}`).join("\n\n");
}

/** Instruções por tipo de cena que valem no capítulo (ou cena) do manuscrito onde o autor está. */
export async function nodeGuides(projectId: string, nodeId?: string | null): Promise<string> {
  if (!nodeId) return "";
  const rows = await sql`SELECT s.number, s.brief->>'tipo_cena' AS tipo FROM manuscript_nodes n
    JOIN outline_chapters c ON c.project_id = n.project_id AND c.node_id IN (n.id, n.parent_id) JOIN outline_scenes s ON s.chapter_id = c.id
    WHERE n.id = ${nodeId} AND n.project_id = ${projectId} ORDER BY s.number`;
  return rows.length ? sceneGuides(projectId, rows.map((r) => ({ n: Number(r.number), tipo: r.tipo as string | null }))) : "";
}

/** Fichas escolhidas para um pedido, em ordem de importância, e quais delas vão com o texto completo. */
export interface EntryPick { ids: string[]; full: Set<string>; }

/** Fichas de uma cena: quem está nela e o lugar (completas), as fichas de consulta e as coisas do mundo citadas (completas),
 *  e os personagens que só são mencionados (resumidos). "around" é o capítulo em volta: dele só entram os lugares. */
export async function sceneEntries(projectId: string, main: string, text: string, around = "", max = 30): Promise<EntryPick> {
  const first = (await citedEntries(projectId, main)).map((c) => c.entry.id);
  const trig = await triggeredEntries(projectId, `${main}\n${text}`);
  const rest = (await citedEntries(projectId, text)).map((c) => c.entry);
  const places = around ? (await citedEntries(projectId, around)).filter((c) => ["location", "region"].includes(c.entry.type)).slice(0, 2).map((c) => c.entry.id) : [];
  const ids = [...new Set([...first, ...trig, ...places, ...rest.filter((e) => e.type !== "character").map((e) => e.id), ...rest.map((e) => e.id)])].slice(0, max);
  const onlyNamed = new Set(rest.filter((e) => e.type === "character" && !first.includes(e.id) && !trig.includes(e.id)).map((e) => e.id));
  return { ids, full: new Set(ids.filter((id) => !onlyNamed.has(id))) };
}

/** Fichas de regras do mundo (magia, religião, conhecimento, espécies, facções). Vão completas a magia e as fichas curtas;
 *  as longas vão resumidas, porque entram completas entre as fichas da cena quando são citadas. */
export async function ruleEntries(projectId: string, except: string[] = []): Promise<EntryPick> {
  const rows = (await sql`
    SELECT id, type::text AS type, body FROM entries WHERE project_id = ${projectId} AND status <> 'archived'
      AND type IN ('magic_system', 'religion', 'lore', 'species', 'faction')
    ORDER BY (status = 'canon') DESC, importance DESC, updated_at DESC LIMIT 20`).filter((r) => !except.includes(r.id as string));
  return { ids: rows.map((r) => r.id as string), full: new Set(rows.filter((r) => r.type === "magic_system" || bodyText(r.body).length <= 1000).map((r) => r.id as string)) };
}

/** Bloco "o que o mundo sabe" das fichas, na ordem dos ids. As que estão em "full" levam também o texto da ficha.
 *  Quando não cabe tudo, as últimas da lista vão resumidas, em vez de sumirem. */
export async function entityBrief(projectId: string, ids: string[], maxChars = 9000, full?: Set<string>): Promise<string> {
  if (!ids.length) return "";
  const es = (await sql`
    SELECT id, title, type::text AS type, aliases, summary, status::text AS status, metadata, body
    FROM entries WHERE project_id = ${projectId} AND id = ANY(${ids}::uuid[])`) as unknown as (IdxEntry & { body: unknown })[];
  const attrs = await sql`SELECT entry_id, key, value, unit FROM attributes WHERE project_id = ${projectId} AND entry_id = ANY(${ids}::uuid[])`;
  const rels = await sql`
    SELECT r.source_id, r.target_id, r.type, r.label, s.title AS s_title, t.title AS t_title
    FROM relationships r JOIN entries s ON s.id = r.source_id JOIN entries t ON t.id = r.target_id
    WHERE r.project_id = ${projectId} AND (r.source_id = ANY(${ids}::uuid[]) OR r.target_id = ANY(${ids}::uuid[]))
    LIMIT 200`;
  const voices = await voicesFor(es.filter((e) => e.type === "character").map((e) => e.id));
  const senses = await sensesFor(es.filter((e) => SENSE_TYPES.has(e.type)).map((e) => e.id));
  const mechs = await mechanicsFor(es.filter((e) => RULE_TYPES.has(e.type)).map((e) => e.id));
  const order = new Map(ids.map((id, i) => [id, i]));
  es.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    // cada ficha em três tamanhos: só o resumo, com os campos, e com o texto completo
  const levels = es.map((e) => {
    const cut = full ? 1500 : 200;
    const lines = [`### ${e.title} (${TYPE_PT[e.type] ?? e.type}${e.status === "canon" ? ", canônico" : ""})`];
    if (e.aliases?.length) lines.push(`Também chamado de: ${e.aliases.join(", ")}`);
    if (e.summary) lines.push(e.summary.trim());
    const min = lines.join("\n");
    const md = Object.entries(e.metadata ?? {}).filter(([k, v]) => k !== "usar_quando" && k !== "tipo_de_cena" && v != null && String(v).trim());
    if (md.length) lines.push(md.map(([k, v]) => `${k}: ${String(v).slice(0, cut)}`).join(" · "));
    const at = attrs.filter((a) => a.entry_id === e.id);
    if (at.length) lines.push(at.map((a) => `${a.key}: ${a.value ?? ""}${a.unit ? ` ${a.unit}` : ""}`).join(" · "));
    const rs = rels.filter((r) => r.source_id === e.id || r.target_id === e.id).slice(0, 8);
    if (rs.length) lines.push("Relações: " + rs.map((r) => `${r.s_title} —${r.label || r.type}→ ${r.t_title}`).join("; "));
    const v = voices.get(e.id);
    if (v) lines.push(...voiceLines(v));
    const sn = senses.get(e.id);
    if (sn) lines.push(...senseLines(sn));
    const mc = mechs.get(e.id);
    if (mc) lines.push(...mechanicLines(mc));
    const mid = lines.join("\n");
    const body = full?.has(e.id) ? bodyText(e.body) : "";
    return body ? [min, mid, `${mid}\n${body}`] : [min, mid];
  });
  const pick: number[] = [];
  let used = 0;
  for (const l of levels) { if (used + l[0].length > maxChars) break; pick.push(0); used += l[0].length; }
  for (const lv of [1, 2]) for (let i = 0; i < pick.length; i++) {
    if (levels[i].length <= lv || pick[i] !== lv - 1) continue;
    const more = levels[i][lv].length - levels[i][pick[i]].length;
    if (used + more > maxChars) continue;
    pick[i] = lv; used += more;
  }
  return pick.map((lv, i) => levels[i][lv]).join("\n\n");
}

/** Onde o trecho está: livro/capítulo/cena, ponto de vista, lugar, quando, resumo e o resumo do nó anterior. */
export async function nodeContext(projectId: string, nodeId: string | null | undefined) {
  if (!nodeId) return { text: "", povId: null as string | null, locationId: null as string | null };
  const [n] = await sql`
    SELECT n.id, n.kind::text AS kind, n.title, n.summary, n.story_time, n.parent_id, n.book_id, n.position,
           n.pov_entry_id, n.location_entry_id, b.title AS book_title,
           pv.title AS pov_title, lc.title AS loc_title, pa.title AS parent_title
    FROM manuscript_nodes n
    JOIN books b ON b.id = n.book_id
    LEFT JOIN entries pv ON pv.id = n.pov_entry_id
    LEFT JOIN entries lc ON lc.id = n.location_entry_id
    LEFT JOIN manuscript_nodes pa ON pa.id = n.parent_id
    WHERE n.id = ${nodeId} AND n.project_id = ${projectId}`;
  if (!n) return { text: "", povId: null, locationId: null };
  const [prev] = await sql`
    SELECT title, summary FROM manuscript_nodes
    WHERE book_id = ${n.book_id} AND parent_id IS NOT DISTINCT FROM ${n.parent_id} AND position < ${n.position}
    ORDER BY position DESC LIMIT 1`;
  const kind = n.kind === "scene" ? "cena" : n.kind === "part" ? "parte" : "capítulo";
  const lines = [`Livro: ${n.book_title}${n.parent_title ? ` › ${n.parent_title}` : ""} › ${kind} "${n.title}"`];
  if (n.pov_title) lines.push(`Ponto de vista: ${n.pov_title}`);
  if (n.loc_title) lines.push(`Onde: ${n.loc_title}`);
  if (n.story_time) lines.push(`Quando: ${n.story_time}`);
  if (n.summary) lines.push(`Resumo desta ${kind}: ${String(n.summary).slice(0, 1500)}`);
  if (prev?.summary) lines.push(`Antes disto ("${prev.title}"): ${String(prev.summary).slice(0, 1000)}`);
  return { text: lines.join("\n"), povId: n.pov_entry_id as string | null, locationId: n.location_entry_id as string | null };
}
