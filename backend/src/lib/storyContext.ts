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

/** Bloco "o que o mundo sabe" das fichas: resumo, detalhes, atributos e relações entre elas. */
export async function entityBrief(projectId: string, ids: string[], maxChars = 9000): Promise<string> {
  if (!ids.length) return "";
  const es = (await sql`
    SELECT id, title, type::text AS type, aliases, summary, status::text AS status, metadata
    FROM entries WHERE project_id = ${projectId} AND id = ANY(${ids}::uuid[])`) as unknown as IdxEntry[];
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
  const out: string[] = [];
  let used = 0;
  for (const e of es) {
    const lines = [`### ${e.title} (${TYPE_PT[e.type] ?? e.type}${e.status === "canon" ? ", canônico" : ""})`];
    if (e.aliases?.length) lines.push(`Também chamado de: ${e.aliases.join(", ")}`);
    if (e.summary) lines.push(e.summary.trim());
    const md = Object.entries(e.metadata ?? {}).filter(([, v]) => v != null && String(v).trim());
    if (md.length) lines.push(md.map(([k, v]) => `${k}: ${String(v).slice(0, 200)}`).join(" · "));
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
    const block = lines.join("\n");
    if (used + block.length > maxChars) break;
    out.push(block); used += block.length;
  }
  return out.join("\n\n");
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
