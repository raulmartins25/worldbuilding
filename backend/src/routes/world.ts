// Sentidos dos lugares e mecânica das regras: uma aba em cada ficha desses tipos.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError } from "../lib/guard";
import { RULE_FIELDS, RULE_TYPES, SENSE_FIELDS, SENSE_TYPES } from "../lib/world";

const body = (fields: readonly string[]) => z.object(Object.fromEntries(fields.map((f) => [f, z.string().max(1500).optional()])));
const SensesBody = body(SENSE_FIELDS);
const MechBody = body(RULE_FIELDS);

async function ownEntry(userId: string, entryId: string) {
  const [e] = await sql`SELECT e.id, e.project_id, e.type::text AS type FROM entries e JOIN projects p ON p.id = e.project_id WHERE e.id = ${entryId} AND p.user_id = ${userId}`;
  if (!e) throw httpError(404, "entry_not_found");
  return e as { id: string; project_id: string; type: string };
}
const clean = (b: Record<string, string | undefined>, fields: readonly string[]) => Object.fromEntries(fields.map((f) => [f, (b[f] ?? "").trim()]));

export async function worldRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/entries/:id/senses", async (req) => {
    const { id } = req.params as { id: string };
    await ownEntry(req.user.sub, id);
    const [s] = await sql`SELECT ${sql(SENSE_FIELDS as unknown as string[])}, updated_at AS "updatedAt" FROM place_senses WHERE entry_id = ${id}`;
    return { senses: s ?? null };
  });
  app.put("/entries/:id/senses", async (req) => {
    const { id } = req.params as { id: string };
    const e = await ownEntry(req.user.sub, id);
    if (!SENSE_TYPES.has(e.type)) throw httpError(400, "Os sentidos são para fichas de lugar ou região.");
    const v = clean(SensesBody.parse(req.body), SENSE_FIELDS);
    const row = { entry_id: id, project_id: e.project_id, ...v };
    await sql`INSERT INTO place_senses ${sql(row)} ON CONFLICT (entry_id) DO UPDATE SET ${sql(v)}, updated_at = now()`;
    return { ok: true };
  });

  app.get("/entries/:id/mechanics", async (req) => {
    const { id } = req.params as { id: string };
    await ownEntry(req.user.sub, id);
    const [m] = await sql`SELECT ${sql(RULE_FIELDS as unknown as string[])}, updated_at AS "updatedAt" FROM rule_mechanics WHERE entry_id = ${id}`;
    return { mechanics: m ?? null };
  });
  app.put("/entries/:id/mechanics", async (req) => {
    const { id } = req.params as { id: string };
    const e = await ownEntry(req.user.sub, id);
    if (!RULE_TYPES.has(e.type)) throw httpError(400, "Custo e limites são para fichas de magia, item, espécie, criatura, divindade, religião ou saber.");
    const v = clean(MechBody.parse(req.body), RULE_FIELDS);
    const row = { entry_id: id, project_id: e.project_id, ...v };
    await sql`INSERT INTO rule_mechanics ${sql(row)} ON CONFLICT (entry_id) DO UPDATE SET ${sql(v)}, updated_at = now()`;
    return { ok: true };
  });
}
