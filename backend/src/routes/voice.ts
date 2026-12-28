// Voz e vícios de IA: perfil de voz de cada personagem, trechos-modelo e palavras banidas.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError, requireProject } from "../lib/guard";
import { STARTER_BANNED } from "../lib/voice";
import { agentConfig, authorBlock } from "../lib/agentRunner";
import { parseJson, runJsonAgent } from "../lib/jsonAgent";
import { bibleDigest, type BibleItem } from "../lib/studio";

const T = (max: number) => z.string().max(max).optional();
const VoiceBody = z.object({
  desejo: T(1500), necessidade: T(1500), medo: T(1000), falha: T(1000), registro: T(500), frases: T(500),
  vocabulario: T(1000), evita: T(1000), cacoetes: T(800), amostras: z.array(z.string().max(500)).max(8).optional(),
});
const SampleBody = z.object({
  title: z.string().max(160).optional(), scene_type: z.enum(["geral", "dialogo", "acao", "introspeccao", "ambiente", "tensao"]).optional(),
  pov_entry_id: z.string().uuid().nullable().optional(), excerpt: z.string().trim().min(20).max(6000).optional(),
  why: z.string().max(600).optional(), active: z.boolean().optional(),
});
const BannedBody = z.object({
  term: z.string().trim().min(2).max(200).optional(), is_regex: z.boolean().optional(),
  category: z.enum(["vicio_ia", "cliche", "anacronismo", "muleta_dialogo", "outro"]).optional(),
  hint: z.string().max(300).optional(), severity: z.enum(["avisar", "bloquear"]).optional(), active: z.boolean().optional(),
});
const SAMPLE_COLS = sql`id, title, scene_type AS "sceneType", pov_entry_id AS "povEntryId", excerpt, why, active, created_at AS "createdAt"`;
const BANNED_COLS = sql`id, term, is_regex AS "isRegex", category, hint, severity, active, created_at AS "createdAt"`;

async function ownEntry(userId: string, entryId: string) {
  const [e] = await sql`SELECT e.id, e.project_id, e.type::text AS type FROM entries e JOIN projects p ON p.id = e.project_id WHERE e.id = ${entryId} AND p.user_id = ${userId}`;
  if (!e) throw httpError(404, "entry_not_found");
  return e as { id: string; project_id: string; type: string };
}
async function ownRow(table: "style_samples" | "style_banned_terms", userId: string, id: string) {
  const [r] = table === "style_samples"
    ? await sql`SELECT s.project_id FROM style_samples s JOIN projects p ON p.id = s.project_id WHERE s.id = ${id} AND p.user_id = ${userId}`
    : await sql`SELECT s.project_id FROM style_banned_terms s JOIN projects p ON p.id = s.project_id WHERE s.id = ${id} AND p.user_id = ${userId}`;
  if (!r) throw httpError(404, "not_found");
}
function checkRegex(term: string | undefined, isRegex: boolean | undefined) {
  if (!term || !isRegex) return;
  try { new RegExp(term, "iu"); } catch { throw httpError(400, "Esse padrão (regex) não é válido."); }
}

export async function voiceRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  // ── perfil de voz ──
  app.get("/entries/:id/voice", async (req) => {
    const { id } = req.params as { id: string };
    await ownEntry(req.user.sub, id);
    const [v] = await sql`SELECT desejo, necessidade, medo, falha, registro, frases, vocabulario, evita, cacoetes, amostras, updated_at AS "updatedAt" FROM character_voices WHERE entry_id = ${id}`;
    return { voice: v ?? null };
  });

  app.put("/entries/:id/voice", async (req) => {
    const { id } = req.params as { id: string };
    const e = await ownEntry(req.user.sub, id);
    const b = VoiceBody.parse(req.body);
    const v = {
      desejo: b.desejo ?? "", necessidade: b.necessidade ?? "", medo: b.medo ?? "", falha: b.falha ?? "", registro: b.registro ?? "",
      frases: b.frases ?? "", vocabulario: b.vocabulario ?? "", evita: b.evita ?? "", cacoetes: b.cacoetes ?? "",
      amostras: (b.amostras ?? []).map((s) => s.trim()).filter(Boolean),
    };
    await sql`
      INSERT INTO character_voices (entry_id, project_id, desejo, necessidade, medo, falha, registro, frases, vocabulario, evita, cacoetes, amostras)
      VALUES (${id}, ${e.project_id}, ${v.desejo}, ${v.necessidade}, ${v.medo}, ${v.falha}, ${v.registro}, ${v.frases}, ${v.vocabulario}, ${v.evita}, ${v.cacoetes}, ${sql.json(v.amostras as never)})
      ON CONFLICT (entry_id) DO UPDATE SET desejo = EXCLUDED.desejo, necessidade = EXCLUDED.necessidade, medo = EXCLUDED.medo, falha = EXCLUDED.falha,
        registro = EXCLUDED.registro, frases = EXCLUDED.frases, vocabulario = EXCLUDED.vocabulario, evita = EXCLUDED.evita,
        cacoetes = EXCLUDED.cacoetes, amostras = EXCLUDED.amostras, updated_at = now()`;
    return { ok: true };
  });

  // ── trechos-modelo ──
  app.get("/projects/:pid/style-samples", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    return { samples: await sql`SELECT ${SAMPLE_COLS} FROM style_samples WHERE project_id = ${pid} ORDER BY created_at DESC` };
  });

  app.post("/projects/:pid/style-samples", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const b = SampleBody.parse(req.body);
    if (!b.excerpt) throw httpError(400, "Cole ou selecione o trecho (pelo menos uma frase).");
    const [s] = await sql`
      INSERT INTO style_samples (project_id, title, scene_type, pov_entry_id, excerpt, why)
      VALUES (${pid}, ${b.title ?? ""}, ${b.scene_type ?? "geral"}, ${b.pov_entry_id ?? null}, ${b.excerpt}, ${b.why ?? ""}) RETURNING ${SAMPLE_COLS}`;
    return { sample: s };
  });

  app.put("/style-samples/:id", async (req) => {
    const { id } = req.params as { id: string };
    await ownRow("style_samples", req.user.sub, id);
    const b = SampleBody.parse(req.body);
    const [s] = await sql`
      UPDATE style_samples SET title = coalesce(${b.title ?? null}, title), scene_type = coalesce(${b.scene_type ?? null}, scene_type),
        excerpt = coalesce(${b.excerpt ?? null}, excerpt), why = coalesce(${b.why ?? null}, why), active = coalesce(${b.active ?? null}, active),
        pov_entry_id = ${b.pov_entry_id === undefined ? sql`pov_entry_id` : b.pov_entry_id}
      WHERE id = ${id} RETURNING ${SAMPLE_COLS}`;
    return { sample: s };
  });

  app.delete("/style-samples/:id", async (req) => {
    const { id } = req.params as { id: string };
    await ownRow("style_samples", req.user.sub, id);
    await sql`DELETE FROM style_samples WHERE id = ${id}`;
    return { ok: true };
  });

  // ── palavras banidas ──
  app.get("/projects/:pid/banned", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    return { terms: await sql`SELECT ${BANNED_COLS} FROM style_banned_terms WHERE project_id = ${pid} ORDER BY created_at` };
  });

  app.post("/projects/:pid/banned", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    // { starter: true } adiciona a lista inicial de vícios de IA (sem duplicar)
    if ((req.body as { starter?: boolean })?.starter) {
      for (const t of STARTER_BANNED) {
        await sql`INSERT INTO style_banned_terms (project_id, term, is_regex, category, hint, severity)
          VALUES (${pid}, ${t.term}, ${!!t.is_regex}, ${t.category}, ${t.hint}, ${t.severity ?? "avisar"}) ON CONFLICT DO NOTHING`;
      }
      return { terms: await sql`SELECT ${BANNED_COLS} FROM style_banned_terms WHERE project_id = ${pid} ORDER BY created_at` };
    }
    // { items: [...] } adiciona várias de uma vez (ex.: as palavras sugeridas que o autor marcou)
    const many = (req.body as { items?: unknown })?.items;
    if (Array.isArray(many)) {
      const list = z.array(BannedBody).max(200).parse(many);
      let added = 0;
      for (const t of list) {
        if (!t.term?.trim()) continue;
        try { checkRegex(t.term, t.is_regex); } catch { continue; }
        const r = await sql`INSERT INTO style_banned_terms (project_id, term, is_regex, category, hint, severity)
          VALUES (${pid}, ${t.term.trim()}, ${!!t.is_regex}, ${t.category ?? "anacronismo"}, ${t.hint ?? ""}, ${t.severity ?? "bloquear"}) ON CONFLICT DO NOTHING RETURNING id`;
        added += r.length;
      }
      return { added, terms: await sql`SELECT ${BANNED_COLS} FROM style_banned_terms WHERE project_id = ${pid} ORDER BY created_at` };
    }
    const b = BannedBody.parse(req.body);
    if (!b.term) throw httpError(400, "Escreva a expressão.");
    checkRegex(b.term, b.is_regex);
    const [t] = await sql`
      INSERT INTO style_banned_terms (project_id, term, is_regex, category, hint, severity)
      VALUES (${pid}, ${b.term}, ${!!b.is_regex}, ${b.category ?? "vicio_ia"}, ${b.hint ?? ""}, ${b.severity ?? "avisar"})
      ON CONFLICT DO NOTHING RETURNING ${BANNED_COLS}`;
    if (!t) throw httpError(409, "Essa expressão já está na lista.");
    return { term: t };
  });

  // a IA (Linguista) sugere palavras e coisas que não existem neste mundo, com a troca; o autor escolhe quais entram
  app.post("/projects/:pid/banned/suggest", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const { foco } = z.object({ foco: z.string().max(1000).optional() }).parse(req.body ?? {});
    const items = (await sql`SELECT id, key, section, title, body, status, priority, blocks, phase FROM bible_items WHERE project_id = ${pid} AND status = 'decidido' ORDER BY section, created_at`) as unknown as BibleItem[];
    const ents = await sql`SELECT title, type::text AS type, left(coalesce(summary, ''), 240) AS s FROM entries WHERE project_id = ${pid} AND status <> 'archived' AND type NOT IN ('chapter','scene','note') ORDER BY importance DESC, title LIMIT 80`;
    const have = await sql`SELECT term FROM style_banned_terms WHERE project_id = ${pid}`;
    const [txt] = await sql`SELECT string_agg(left(coalesce(body_text, ''), 4000), E'\n\n') AS t FROM (SELECT body_text FROM manuscript_nodes WHERE project_id = ${pid} AND kind = 'chapter' ORDER BY updated_at DESC LIMIT 2) x`;
    const [{ draft }] = await sql`SELECT coalesce((SELECT left(coalesce(final, draft, ''), 6000) FROM chapter_jobs WHERE project_id = ${pid} AND (final IS NOT NULL OR draft IS NOT NULL) ORDER BY updated_at DESC LIMIT 1), '') AS draft`;
    const cfg = await agentConfig(pid, "linguist");
    const system = [
      "Você é o LINGUISTA de um romance em português do Brasil. Liste palavras, objetos, conceitos e expressões que NÃO existem neste mundo, pelo nível de tecnologia, pela época e pela cultura dele, " +
        "e que uma IA escrevendo em português moderno usaria sem perceber (anacronismos). Para cada uma, dê a troca que existe no mundo.",
      "Pense em: transporte (carro, ônibus, trem), medidas de tempo e distância (minuto, segundo, quilômetro, metro — se não existirem), tecnologia (relógio de pulso, telefone, eletricidade, pólvora), " +
        "materiais (plástico, borracha), roupas e objetos modernos, comidas de outro continente, expressões e gírias atuais, nomes de religiões ou instituições do nosso mundo (\"Deus\" no singular, \"igreja\", \"polícia\", \"hospital\"), " +
        "e palavras do nosso mundo que o glossário já trocou por termos próprios.",
      "Use o português do Brasil. Prefira o termo na forma do singular (o sistema já pega o plural). Só inclua o que for realmente estranho para este mundo; se a tecnologia existir lá, não liste. Entre 20 e 45 itens, os mais prováveis primeiro.",
      `Responda SOMENTE com um objeto JSON válido. Formato: {"palavras":[{"termo":"carro","troca":"carroça, carreta","motivo":"não há motores"}]}`,
      authorBlock(cfg),
    ].filter(Boolean).join("\n\n");
    const user = [
      items.length ? `## Bíblia do livro (decidido)\n${bibleDigest(items, 22000)}` : "## Bíblia do livro\n(quase vazia: use as fichas, o texto e o guia de estilo para deduzir a época)",
      ents.length ? `## Fichas do mundo\n${ents.map((e) => `- ${e.title} (${e.type})${e.s ? `: ${e.s}` : ""}`).join("\n")}` : "",
      (txt?.t || draft) ? `## Trecho do livro (para sentir a época e achar palavras que já escaparam)\n${String(txt?.t || draft).slice(0, 8000)}` : "",
      have.length ? `## Já estão na lista (não repita)\n${have.map((h) => h.term).join(", ")}` : "",
      foco ? `## O autor pediu\n${foco}` : "",
    ].filter(Boolean).join("\n\n");
    const r = await runJsonAgent(cfg, [{ role: "system", content: system }, { role: "user", content: user }], { projectId: pid, userId: req.user.sub, action: "vocab_suggest", maxTokens: 4000 });
    const known = new Set(have.map((h) => String(h.term).toLowerCase()));
    const palavras = (parseJson<{ palavras?: any[] }>(r.text).palavras ?? []).filter((p) => p?.termo).map((p) => ({
      termo: String(p.termo).trim().slice(0, 80), troca: String(p.troca ?? "").trim().slice(0, 200), motivo: String(p.motivo ?? "").trim().slice(0, 200),
    })).filter((p) => p.termo && !known.has(p.termo.toLowerCase())).slice(0, 60);
    return { palavras, costUsd: r.costUsd };
  });

  app.put("/banned/:id", async (req) => {
    const { id } = req.params as { id: string };
    await ownRow("style_banned_terms", req.user.sub, id);
    const b = BannedBody.parse(req.body);
    checkRegex(b.term, b.is_regex);
    const [t] = await sql`
      UPDATE style_banned_terms SET term = coalesce(${b.term ?? null}, term), is_regex = coalesce(${b.is_regex ?? null}, is_regex),
        category = coalesce(${b.category ?? null}, category), hint = coalesce(${b.hint ?? null}, hint),
        severity = coalesce(${b.severity ?? null}, severity), active = coalesce(${b.active ?? null}, active)
      WHERE id = ${id} RETURNING ${BANNED_COLS}`;
    return { term: t };
  });

  app.delete("/banned/:id", async (req) => {
    const { id } = req.params as { id: string };
    await ownRow("style_banned_terms", req.user.sub, id);
    await sql`DELETE FROM style_banned_terms WHERE id = ${id}`;
    return { ok: true };
  });
}
