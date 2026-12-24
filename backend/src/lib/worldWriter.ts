// Grava no Universo o que a Criação decidiu: fichas (com nó no quadro), relações e blocos do Guia de Estilo.
import { sql } from "../db/raw";

export const ENTRY_TYPES = new Set(["character", "location", "region", "faction", "item", "magic_system", "species", "creature", "deity", "religion", "event", "lore", "language", "note"]);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Põe/atualiza um bloco gerado pela Fundação dentro do Guia de Estilo, sem mexer no resto. */
export function putBlock(guide: string, label: string, body: string) {
  const start = `### ${label} (gerado pela Criação)`, end = `### fim: ${label}`;
  const block = `${start}\n${body.trim()}\n${end}`;
  const re = new RegExp(`${esc(start)}[\\s\\S]*?${esc(end)}`);
  return re.test(guide) ? guide.replace(re, block) : `${guide.trim() ? `${guide.trim()}\n\n` : ""}${block}`;
}

export interface Ficha { tipo?: string; titulo?: string; resumo?: string; detalhes?: Record<string, unknown>; apelidos?: string[]; }
/** Cria ou atualiza fichas (pelo título) e as põe no quadro; devolve título → id. */
export async function upsertEntries(pid: string, owner: string, fichas: Ficha[], origem: string) {
  const ids = new Map<string, string>();
  await sql.begin(async (tx) => {
    let [board] = await tx`SELECT id FROM boards WHERE project_id = ${pid} ORDER BY created_at LIMIT 1`;
    if (!board) [board] = await tx`INSERT INTO boards (project_id, name) VALUES (${pid}, 'Main') RETURNING id`;
    let [{ n }] = await tx`SELECT count(*)::int AS n FROM board_nodes WHERE board_id = ${board.id}`;
    for (const f of fichas) {
      const title = String(f.titulo ?? "").trim().slice(0, 200);
      if (!title) continue;
      const type = ENTRY_TYPES.has(String(f.tipo)) ? String(f.tipo) : "lore";
      const det = Object.fromEntries(Object.entries(f.detalhes ?? {}).filter(([, v]) => v != null && String(v).trim()).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
      const body = { type: "doc", content: [
        ...(f.resumo ? [{ type: "paragraph", content: [{ type: "text", text: f.resumo }] }] : []),
        ...Object.entries(det).map(([k, v]) => ({ type: "paragraph", content: [{ type: "text", text: `${k.replace(/_/g, " ")}: `, marks: [{ type: "bold" }] }, { type: "text", text: v }] })),
      ] };
      const aliases = (f.apelidos ?? []).map((a) => String(a).trim()).filter((a) => a && a.toLowerCase() !== title.toLowerCase()).slice(0, 10);
      const [ex] = await tx`SELECT id, aliases FROM entries WHERE project_id = ${pid} AND lower(title) = lower(${title}) LIMIT 1`;
      if (ex) {
        const merged = [...new Set([...(ex.aliases as string[] ?? []), ...aliases])];
        await tx`UPDATE entries SET summary = ${f.resumo ?? null}, body = ${tx.json(body as never)}, aliases = ${merged},
          metadata = metadata || ${tx.json({ ...det, origem } as never)}, updated_at = now() WHERE id = ${ex.id}`;
        ids.set(title.toLowerCase(), ex.id as string);
      } else {
        const [e] = await tx`INSERT INTO entries (user_id, project_id, type, title, summary, body, status, aliases, metadata)
          VALUES (${owner}, ${pid}, ${type}, ${title}, ${f.resumo ?? null}, ${tx.json(body as never)}, 'draft', ${aliases}, ${tx.json({ ...det, origem } as never)})
          RETURNING id`;
        await tx`INSERT INTO board_nodes (project_id, board_id, entry_id, kind, x, y) VALUES (${pid}, ${board.id}, ${e.id}, 'card', ${60 + (n % 5) * 220}, ${60 + Math.floor(n / 5) * 130})`;
        n++;
        ids.set(title.toLowerCase(), e.id as string);
      }
    }
  });
  return ids;
}

export async function linkEntries(pid: string, rels: { de?: string; para?: string; tipo?: string }[], known: Map<string, string>) {
  let count = 0;
  const idOf = async (name?: string) => {
    if (!name) return null;
    const k = name.trim().toLowerCase();
    if (known.has(k)) return known.get(k)!;
    const [e] = await sql`SELECT id FROM entries WHERE project_id = ${pid} AND (lower(title) = ${k} OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE lower(a) = ${k})) LIMIT 1`;
    return (e?.id as string) ?? null;
  };
  for (const r of rels.slice(0, 80)) {
    const a = await idOf(r.de), b = await idOf(r.para);
    const type = String(r.tipo ?? "").trim().slice(0, 40) || "ligado_a";
    if (!a || !b || a === b) continue;
    const [dup] = await sql`SELECT 1 FROM relationships WHERE project_id = ${pid} AND source_id = ${a} AND target_id = ${b} AND type = ${type}`;
    if (dup) continue;
    if (type === "contem") { await sql`INSERT INTO memberships (project_id, container_id, member_id) VALUES (${pid}, ${a}, ${b}) ON CONFLICT DO NOTHING`; }
    else await sql`INSERT INTO relationships (project_id, source_id, target_id, type) VALUES (${pid}, ${a}, ${b}, ${type})`;
    const nodes = await sql`SELECT id, entry_id, board_id FROM board_nodes WHERE project_id = ${pid} AND entry_id IN (${a}, ${b})`;
    const na = nodes.find((x) => x.entry_id === a), nb = nodes.find((x) => x.entry_id === b);
    if (na && nb && na.board_id === nb.board_id) await sql`INSERT INTO board_edges (project_id, board_id, source_node_id, target_node_id, label) VALUES (${pid}, ${na.board_id}, ${na.id}, ${nb.id}, ${type})`;
    count++;
  }
  return count;
}
