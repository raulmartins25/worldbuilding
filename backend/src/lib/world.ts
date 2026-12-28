// Sentidos dos lugares e mecânica das regras do mundo: o que o Escritor, o Arquiteto e o revisor de regras recebem
// junto com a ficha (ver entityBrief em storyContext.ts).
import { sql } from "../db/raw";

export const SENSE_TYPES = new Set(["location", "region"]);
export const RULE_TYPES = new Set(["magic_system", "item", "species", "creature", "deity", "religion", "lore"]);

export const SENSE_FIELDS = ["visao", "sons", "cheiros", "texturas", "gostos", "luz", "vida", "perigos", "detalhe", "evitar", "vocabulario"] as const;
export const RULE_FIELDS = ["efeito", "custo", "limite", "excecoes", "sinais", "quem_pode", "consequencia", "nunca"] as const;
export type Senses = Record<(typeof SENSE_FIELDS)[number], string> & { entry_id?: string };
export type Mechanics = Record<(typeof RULE_FIELDS)[number], string> & { entry_id?: string };

const t = (v?: string) => (v ?? "").trim();

export function senseLines(s: Senses): string[] {
  const out: string[] = [];
  const sent = [t(s.visao) && `vê ${t(s.visao)}`, t(s.sons) && `ouve ${t(s.sons)}`, t(s.cheiros) && `cheira ${t(s.cheiros)}`,
    t(s.texturas) && `toque ${t(s.texturas)}`, t(s.gostos) && `gosto ${t(s.gostos)}`].filter(Boolean);
  if (sent.length) out.push(`SENTIDOS: ${sent.join("; ")}`);
  if (t(s.luz)) out.push(`Luz e clima ao longo do dia: ${t(s.luz)}`);
  if (t(s.vida)) out.push(`Quem circula e quando: ${t(s.vida)}`);
  if (t(s.perigos)) out.push(`Perigos: ${t(s.perigos)}`);
  if (t(s.detalhe)) out.push(`Detalhe que só este lugar tem: ${t(s.detalhe)}`);
  if (t(s.evitar)) out.push(`Ao descrever, evite: ${t(s.evitar)}`);
  if (t(s.vocabulario)) out.push(`Fala local (use nos diálogos e na voz de quem é daqui): ${t(s.vocabulario)}`);
  return out;
}

export function mechanicLines(m: Mechanics): string[] {
  const out: string[] = [];
  if (t(m.efeito)) out.push(`O que faz: ${t(m.efeito)}`);
  if (t(m.custo)) out.push(`CUSTO: ${t(m.custo)}`);
  if (t(m.limite)) out.push(`LIMITE: ${t(m.limite)}`);
  if (t(m.excecoes)) out.push(`Exceções: ${t(m.excecoes)}`);
  if (t(m.sinais)) out.push(`Como aparece na prosa: ${t(m.sinais)}`);
  if (t(m.quem_pode)) out.push(`Quem pode: ${t(m.quem_pode)}`);
  if (t(m.consequencia)) out.push(`Se abusar ou quebrar: ${t(m.consequencia)}`);
  if (t(m.nunca)) out.push(`NUNCA permite: ${t(m.nunca)}`);
  return out;
}

export async function sensesFor(ids: string[]): Promise<Map<string, Senses>> {
  if (!ids.length) return new Map();
  const rows = (await sql`SELECT * FROM place_senses WHERE entry_id = ANY(${ids}::uuid[])`) as unknown as Senses[];
  return new Map(rows.map((r) => [r.entry_id!, r]));
}

export async function mechanicsFor(ids: string[]): Promise<Map<string, Mechanics>> {
  if (!ids.length) return new Map();
  const rows = (await sql`SELECT * FROM rule_mechanics WHERE entry_id = ANY(${ids}::uuid[])`) as unknown as Mechanics[];
  return new Map(rows.map((r) => [r.entry_id!, r]));
}

/** Para o Arquiteto: os lugares com sentidos e as regras com custo, em poucas linhas cada. */
export async function worldDigest(projectId: string, maxChars = 9000): Promise<string> {
  const places = await sql`SELECT e.title, s.* FROM place_senses s JOIN entries e ON e.id = s.entry_id
    WHERE s.project_id = ${projectId} AND e.status <> 'archived' ORDER BY e.importance DESC, e.title LIMIT 40`;
  const rules = await sql`SELECT e.title, m.* FROM rule_mechanics m JOIN entries e ON e.id = m.entry_id
    WHERE m.project_id = ${projectId} AND e.status <> 'archived' ORDER BY e.importance DESC, e.title LIMIT 40`;
  const out: string[] = [];
  let used = 0;
  const push = (b: string) => { if (used + b.length <= maxChars) { out.push(b); used += b.length; } };
  for (const r of rules) { const l = mechanicLines(r as unknown as Mechanics); if (l.length) push(`### ${r.title} (regra)\n${l.join("\n")}`); }
  for (const p of places) { const l = senseLines(p as unknown as Senses); if (l.length) push(`### ${p.title} (lugar)\n${l.join("\n")}`); }
  return out.join("\n");
}
