// Próximo capítulo: trabalhos (briefing → plano → escrita/revisão/edição → aprovação → Arquivista).
import { noOpenHandoffCol } from "../lib/handoff";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError, requireProject } from "../lib/guard";
import { REVIEW_AGENTS } from "../lib/review";
import { recordDecision } from "../lib/outlineJobs";
import { docText } from "./manuscript";
import {
  runPlanning, runWriting, runArchivist, runRewriteCheck, estimateJob, normalizePlan, proseToDoc, countWords, type Plan, type ArchiveProposal,
} from "../lib/chapterPipeline";

const STALE_MIN = 30;
const JOB_COLS = sql`
  id, book_id AS "bookId", after_node_id AS "afterNodeId", status, step, brief, plan, draft, final,
  editor_notes AS "editorNotes", review, progress, archive, node_id AS "nodeId", cost_usd::float AS "costUsd",
  error, created_at AS "createdAt", updated_at AS "updatedAt"`;

const ENTRY_TYPES = new Set(["character", "location", "region", "faction", "item", "magic_system", "species", "creature", "deity", "religion", "event", "lore", "language", "note"]);

async function jobOf(userId: string, id: string) {
  const [j] = await sql`SELECT j.id, j.project_id, j.status, j.plan, j.brief, j.node_id FROM chapter_jobs j JOIN projects p ON p.id = j.project_id WHERE j.id = ${id} AND p.user_id = ${userId}`;
  if (!j) throw httpError(404, "job_not_found");
  return j as { id: string; project_id: string; status: string; plan: Plan | null; brief: Record<string, unknown>; node_id: string | null };
}

async function expireStale(where: { id?: string; projectId?: string }) {
  const cond = where.id ? sql`id = ${where.id}` : sql`project_id = ${where.projectId!}`;
  await sql`
    UPDATE chapter_jobs SET status = 'failed', step = null, error = 'interrompido (o servidor reiniciou no meio do trabalho)',
      progress = (SELECT coalesce(jsonb_agg(CASE WHEN e->>'status' = 'running' THEN e || '{"status":"failed"}'::jsonb ELSE e END ORDER BY ord), '[]'::jsonb)
                  FROM jsonb_array_elements(progress) WITH ORDINALITY AS t(e, ord))
    WHERE ${cond} AND status IN ('planning', 'writing') AND updated_at < now() - make_interval(mins => ${STALE_MIN}) AND ${noOpenHandoffCol("chapter_jobs.project_id")}`;
  await sql`UPDATE chapter_jobs SET archive = archive || '{"status":"failed","error":"interrompido"}'::jsonb
    WHERE ${cond} AND archive->>'status' = 'running' AND updated_at < now() - make_interval(mins => ${STALE_MIN}) AND ${noOpenHandoffCol("chapter_jobs.project_id")}`;
}

const PLAN_STEPS = [{ key: "summarizer", label: "Memória da história", status: "pending" }, { key: "planner", label: "Planejador", status: "pending" }];
const LABEL: Record<string, string> = {
  continuity: "Continuidade", world_rules: "Regras do mundo", dialogue: "Diálogo", prose: "Prosa", structure: "Estrutura", grammar: "Gramática", repetition: "Repetição", critic: "Leitor crítico",
};

export interface NewJob {
  bookId: string; afterNodeId?: string | null; title?: string; goal: string; words: number; povEntryId?: string | null;
  notes?: string; reviewers: (typeof REVIEW_AGENTS)[number][]; outlineChapterId?: string | null;
}
/** Cria um trabalho de "Próximo capítulo" e começa o plano em segundo plano (usado pela tela e pela Estrutura). */
export async function startChapterJob(pid: string, userId: string, b: NewJob, log?: (e: unknown) => void) {
  const [book] = await sql`SELECT id FROM books WHERE id = ${b.bookId} AND project_id = ${pid}`;
  if (!book) throw httpError(404, "book_not_found");
  if (b.afterNodeId) {
    const [n] = await sql`SELECT id FROM manuscript_nodes WHERE id = ${b.afterNodeId} AND book_id = ${b.bookId}`;
    if (!n) throw httpError(400, "after_node_invalid");
  }
  let povTitle: string | null = null;
  if (b.povEntryId) {
    const [e] = await sql`SELECT title FROM entries WHERE id = ${b.povEntryId} AND project_id = ${pid}`;
    if (!e) throw httpError(400, "pov_invalid");
    povTitle = e.title as string;
  }
  await expireStale({ projectId: pid });
  const [busy] = await sql`SELECT id FROM chapter_jobs WHERE project_id = ${pid} AND status IN ('planning', 'writing') LIMIT 1`;
  if (busy) throw httpError(409, "Já tem um capítulo sendo planejado ou escrito neste mundo. Espere terminar.");
  const brief = { title: b.title?.trim() || undefined, goal: b.goal, words: b.words, povEntryId: b.povEntryId ?? null, povTitle, notes: b.notes?.trim() || undefined,
    reviewers: b.reviewers, outlineChapterId: b.outlineChapterId ?? null };
  const [job] = await sql`
    INSERT INTO chapter_jobs (project_id, user_id, book_id, after_node_id, brief, progress, step)
    VALUES (${pid}, ${userId}, ${b.bookId}, ${b.afterNodeId ?? null}, ${sql.json(brief as never)}, ${sql.json(PLAN_STEPS as never)}, 'Preparando')
    RETURNING ${JOB_COLS}`;
  void runPlanning(job.id as string).catch((e) => log?.(e));
  return job;
}

export async function chapterRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/projects/:pid/chapter-jobs", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    await expireStale({ projectId: pid });
    const jobs = await sql`
      SELECT id, status, step, brief->>'goal' AS goal, coalesce(plan->>'titulo', brief->>'title') AS title, node_id AS "nodeId",
             cost_usd::float AS "costUsd", created_at AS "createdAt"
      FROM chapter_jobs WHERE project_id = ${pid} AND status <> 'discarded' ORDER BY created_at DESC LIMIT 20`;
    return { jobs };
  });

  app.get("/projects/:pid/chapter-jobs/estimate", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const q = z.object({
      bookId: z.string().uuid(), afterNodeId: z.string().uuid().optional(), words: z.coerce.number().int().min(300).max(12000).default(2500),
      reviewers: z.string().default(""), goal: z.string().max(4000).default(""), pov: z.string().max(200).optional(),
    }).parse(req.query);
    const reviewers = q.reviewers.split(",").filter((k) => (REVIEW_AGENTS as readonly string[]).includes(k));
    return estimateJob(pid, q.bookId, q.afterNodeId ?? null, q.words, reviewers, q.goal, q.pov);
  });

  app.post("/projects/:pid/chapter-jobs", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const b = z.object({
      bookId: z.string().uuid(), afterNodeId: z.string().uuid().nullable().optional(),
      title: z.string().max(200).optional(), goal: z.string().trim().min(10, "Conte em pelo menos uma frase o que precisa acontecer.").max(4000),
      words: z.number().int().min(300).max(12000), povEntryId: z.string().uuid().nullable().optional(),
      notes: z.string().max(4000).optional(), reviewers: z.array(z.enum(REVIEW_AGENTS)).max(REVIEW_AGENTS.length).default([]),
    }).parse(req.body);
    const job = await startChapterJob(pid, req.user.sub, b, (e) => req.log.error({ err: e }, "plan_failed"));
    return { job };
  });

  app.get("/chapter-jobs/:id", async (req) => {
    const { id } = req.params as { id: string };
    await jobOf(req.user.sub, id);
    await expireStale({ id });
    const [job] = await sql`SELECT ${JOB_COLS} FROM chapter_jobs WHERE id = ${id}`;
    return { job };
  });

  app.put("/chapter-jobs/:id/plan", async (req) => {
    const { id } = req.params as { id: string };
    const j = await jobOf(req.user.sub, id);
    if (j.status !== "plan_ready") throw httpError(409, "O plano só pode ser editado antes de escrever.");
    const b = z.object({ plan: z.record(z.unknown()) }).parse(req.body);
    const plan = normalizePlan(b.plan as Partial<Plan>, Number(j.brief.words) || 2500);
    await sql`UPDATE chapter_jobs SET plan = ${sql.json(plan as never)}, updated_at = now() WHERE id = ${id}`;
    return { plan };
  });

  app.post("/chapter-jobs/:id/replan", async (req) => {
    const { id } = req.params as { id: string };
    const j = await jobOf(req.user.sub, id);
    if (!["plan_ready", "failed"].includes(j.status)) throw httpError(409, "Agora não dá para refazer o plano.");
    const b = z.object({ instruction: z.string().max(2000).optional() }).parse(req.body ?? {});
    await sql`UPDATE chapter_jobs SET status = 'planning', step = 'Planejando de novo', error = null,
      progress = ${sql.json([{ key: "planner", label: "Planejador", status: "pending" }] as never)}, updated_at = now() WHERE id = ${id}`;
    void runPlanning(id, { replan: !!j.plan, instruction: b.instruction?.trim() || undefined }).catch((e) => req.log.error({ err: e }, "replan_failed"));
    return { ok: true };
  });

  app.post("/chapter-jobs/:id/write", async (req) => {
    const { id } = req.params as { id: string };
    const j = await jobOf(req.user.sub, id);
    if (!j.plan) throw httpError(409, "Ainda não há plano.");
    if (!["plan_ready", "failed", "ready"].includes(j.status)) throw httpError(409, "Agora não dá para escrever.");
    const { comAnotacoes, decisoes } = z.object({
      comAnotacoes: z.boolean().optional(),
      decisoes: z.array(z.object({ pergunta: z.string().max(600), resposta: z.string().max(3000), onde: z.string().max(160).optional() })).max(20).optional(),
    }).parse(req.body ?? {});
    // respostas do autor às perguntas sobre o mundo: viram decisões na bíblia e notas para o Escritor
    const answered = (decisoes ?? []).filter((d) => d.resposta.trim());
    if (answered.length) {
      for (const d of answered) {
        const slug = d.pergunta.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 50) || "decisao";
        await recordDecision(j.project_id, `mundo.decisao.${slug}`, d.pergunta.slice(0, 200), `${d.resposta.trim()}${d.onde && d.onde !== "bíblia" ? `\n(ficha: ${d.onde})` : ""}`);
      }
      const block = `Decisões do autor sobre o mundo (são fatos; use-os):\n${answered.map((d) => `- ${d.pergunta.trim()} → ${d.resposta.trim()}`).join("\n")}`;
      const notes = [String(j.brief.notes ?? "").replace(/\n*Decisões do autor sobre o mundo[\s\S]*$/, "").trim(), block].filter(Boolean).join("\n\n").slice(0, 8000);
      await sql`UPDATE chapter_jobs SET brief = brief || ${sql.json({ notes } as never)} WHERE id = ${id}`;
    }
    await sql`UPDATE chapter_jobs SET brief = brief || '{"rewriteCheck": null}'::jsonb WHERE id = ${id}`;
    let rewrite: { scenes: string[]; items: unknown[] } | null = null;
    if (comAnotacoes) {
      const [prev] = await sql`SELECT draft, review FROM chapter_jobs WHERE id = ${id}`;
      const items = Array.isArray(prev?.review) ? (prev.review as unknown[]) : [];
      if (!prev?.draft || !items.length) throw httpError(409, "Não há rascunho com anotações dos revisores para reaproveitar.");
      rewrite = { scenes: String(prev.draft).split(/\n\n\* \* \*\n\n/), items: items.slice(0, 80) };
    }
    await sql`UPDATE chapter_jobs SET brief = brief || ${sql.json({ rewrite } as never)} WHERE id = ${id}`;
    const reviewers = (j.brief.reviewers as string[]) ?? [];
    const steps = [
      { key: "writer", label: "Escritor", status: "pending" },
      ...reviewers.map((k) => ({ key: `r:${k}`, label: LABEL[k] ?? k, status: "pending", group: "review" })),
      { key: "chief_editor", label: "Editor-chefe", status: "pending" },
    ];
    await sql`UPDATE chapter_jobs SET status = 'writing', step = 'Começando a escrever', error = null, draft = null, final = null, editor_notes = null,
      review = '[]'::jsonb, progress = ${sql.json(steps as never)}, updated_at = now() WHERE id = ${id}`;
    void runWriting(id).catch((e) => req.log.error({ err: e }, "write_failed"));
    return { ok: true };
  });

  // antes de reescrever com as anotações: separa as que dependem de uma decisão do autor (passo de IA em segundo plano)
  app.post("/chapter-jobs/:id/rewrite-check", async (req) => {
    const { id } = req.params as { id: string };
    const j = await jobOf(req.user.sub, id);
    if (!["ready", "failed"].includes(j.status)) throw httpError(409, "Agora não dá para reescrever.");
    const [row] = await sql`SELECT jsonb_array_length(review) AS n, draft FROM chapter_jobs WHERE id = ${id}`;
    if (!row?.draft || (!Number(row.n) && !((j.brief.emAberto as string[] | undefined)?.length))) throw httpError(409, "Não há anotações para reaproveitar.");
    await sql`UPDATE chapter_jobs SET brief = brief || ${sql.json({ rewriteCheck: { status: "running" } } as never)}, updated_at = now() WHERE id = ${id}`;
    void runRewriteCheck(id).catch((e) => req.log.error({ err: e }, "rewrite_check_failed"));
    return { ok: true };
  });

  app.post("/chapter-jobs/:id/discard", async (req) => {
    const { id } = req.params as { id: string };
    const j = await jobOf(req.user.sub, id);
    if (["planning", "writing"].includes(j.status)) throw httpError(409, "Espere a etapa atual terminar.");
    await sql`UPDATE chapter_jobs SET status = 'discarded', updated_at = now() WHERE id = ${id}`;
    return { ok: true };
  });

  // aprova: cria o capítulo no livro (rascunho do Escritor e versão do Editor-chefe ficam nas Versões)
  app.post("/chapter-jobs/:id/approve", async (req) => {
    const { id } = req.params as { id: string };
    await jobOf(req.user.sub, id);
    const b = z.object({ version: z.enum(["final", "draft"]).default("final"), title: z.string().max(200).optional() }).parse(req.body ?? {});
    const [job] = await sql`SELECT * FROM chapter_jobs WHERE id = ${id}`;
    if (job.status !== "ready") throw httpError(409, "O capítulo ainda não está pronto.");
    const text = String((b.version === "final" ? job.final : job.draft) ?? job.draft ?? "");
    if (!text.trim()) throw httpError(400, "Não há texto para aprovar.");
    const plan = job.plan as Plan;
    const title = b.title?.trim() || plan.titulo || (job.brief as { title?: string }).title || "Novo capítulo";

    const node = await sql.begin(async (tx) => {
      let parentId: string | null = null; let position: number;
      let after = job.after_node_id
        ? (await tx`SELECT id, kind::text AS kind, parent_id, position FROM manuscript_nodes WHERE id = ${job.after_node_id}`)[0]
        : undefined;
      if (after?.kind === "scene") after = (await tx`SELECT id, kind::text AS kind, parent_id, position FROM manuscript_nodes WHERE id = ${after.parent_id}`)[0];
      if (after?.kind === "part") {
        parentId = after.id as string;
        const [m] = await tx`SELECT coalesce(max(position) + 1, 0) AS next FROM manuscript_nodes WHERE parent_id = ${parentId}`;
        position = Number(m.next);
      } else if (after) {
        parentId = (after.parent_id as string | null) ?? null;
        position = Number(after.position) + 1;
        await tx`UPDATE manuscript_nodes SET position = position + 1 WHERE book_id = ${job.book_id} AND parent_id IS NOT DISTINCT FROM ${parentId} AND position >= ${position}`;
      } else {
        const [m] = await tx`SELECT coalesce(max(position) + 1, 0) AS next FROM manuscript_nodes WHERE book_id = ${job.book_id} AND parent_id IS NULL`;
        position = Number(m.next);
      }
      const doc = proseToDoc(text);
      const plain = docText(doc);
      const [n] = await tx`
        INSERT INTO manuscript_nodes (project_id, book_id, parent_id, kind, title, position, status, summary, body, body_text, word_count, pov_entry_id)
        VALUES (${job.project_id}, ${job.book_id}, ${parentId}, 'chapter', ${title}, ${position}, 'draft', ${plan.logline || null},
                ${tx.json(doc as never)}, ${plain}, ${countWords(plain)}, ${(job.brief as { povEntryId?: string }).povEntryId ?? null})
        RETURNING id, title`;
      if (job.draft) {
        const d = proseToDoc(String(job.draft));
        await tx`INSERT INTO manuscript_versions (node_id, body, word_count, label, auto) VALUES (${n.id}, ${tx.json(d as never)}, ${countWords(docText(d))}, 'Rascunho do Escritor', false)`;
      }
      if (job.final && job.final !== job.draft) {
        const f = proseToDoc(String(job.final));
        await tx`INSERT INTO manuscript_versions (node_id, body, word_count, label, auto) VALUES (${n.id}, ${tx.json(f as never)}, ${countWords(docText(f))}, 'Versão do Editor-chefe', false)`;
      }
      await tx`UPDATE chapter_jobs SET status = 'approved', node_id = ${n.id}, updated_at = now() WHERE id = ${id}`;
      const oc = (job.brief as { outlineChapterId?: string | null }).outlineChapterId;
      if (oc) await tx`UPDATE outline_chapters SET node_id = ${n.id}, job_id = ${id}, updated_at = now() WHERE id = ${oc}`;
      return n;
    });
    return { node };
  });

  // Arquivista: proposta (em segundo plano) e aplicação do que o autor marcar
  app.post("/chapter-jobs/:id/archive", async (req) => {
    const { id } = req.params as { id: string };
    const j = await jobOf(req.user.sub, id);
    if (j.status !== "approved" || !j.node_id) throw httpError(409, "Aprove o capítulo primeiro.");
    await sql`UPDATE chapter_jobs SET archive = '{"status":"running"}'::jsonb, updated_at = now() WHERE id = ${id}`;
    void runArchivist(id).catch((e) => req.log.error({ err: e }, "archive_failed"));
    return { ok: true };
  });

  app.post("/chapter-jobs/:id/archive/apply", async (req) => {
    const { id } = req.params as { id: string };
    const j = await jobOf(req.user.sub, id);
    const b = z.object({
      resumo: z.boolean().default(false), novas: z.array(z.number().int().min(0)).default([]),
      atualizacoes: z.array(z.number().int().min(0)).default([]), eventos: z.array(z.number().int().min(0)).default([]),
      estados: z.boolean().default(false), revelacoes: z.boolean().default(false), promessas: z.boolean().default(false),
    }).parse(req.body);
    const [row] = await sql`SELECT archive, node_id, user_id FROM chapter_jobs WHERE id = ${id}`;
    const arch = row.archive as { status: string; proposal?: ArchiveProposal } | null;
    if (!arch?.proposal || arch.status !== "ready") throw httpError(409, "Não há proposta do Arquivista para aplicar.");
    const p = arch.proposal;
    const [node] = await sql`SELECT id, title FROM manuscript_nodes WHERE id = ${row.node_id}`;
    if (!node) throw httpError(404, "Capítulo não encontrado.");
    const [proj] = await sql`SELECT user_id FROM projects WHERE id = ${j.project_id}`;
    const owner = proj.user_id as string;
    const chap = String(node.title);
    const counts = { resumo: 0, novas: 0, atualizacoes: 0, eventos: 0, estados: 0, revelacoes: 0, promessas: 0, ignoradas: 0 };

    await sql.begin(async (tx) => {
      const findEntry = async (name: string) => {
        const n = name.trim().toLocaleLowerCase("pt-BR");
        const [e] = await tx`SELECT id, body FROM entries WHERE project_id = ${j.project_id}
          AND (lower(title) = ${n} OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE lower(a) = ${n})) LIMIT 1`;
        return e as { id: string; body: { type?: string; content?: unknown[] } } | undefined;
      };
      const para = (label: string, text: string) => ({ type: "paragraph", content: [{ type: "text", text: `${label}: `, marks: [{ type: "bold" }] }, { type: "text", text }] });

      if (b.resumo && p.resumo) { await tx`UPDATE manuscript_nodes SET summary = ${p.resumo} WHERE id = ${node.id}`; counts.resumo = 1; }

      for (const i of b.novas) {
        const f = p.novas_fichas[i]; if (!f) continue;
        if (await findEntry(f.titulo)) { counts.ignoradas++; continue; }
        const type = ENTRY_TYPES.has(f.tipo) ? f.tipo : "note";
        const body = { type: "doc", content: [para("Apareceu em", chap), ...(f.resumo ? [{ type: "paragraph", content: [{ type: "text", text: f.resumo }] }] : [])] };
        const aliases = (f.apelidos ?? []).map((a) => String(a).trim()).filter(Boolean).slice(0, 10);
        await tx`INSERT INTO entries (user_id, project_id, type, title, summary, body, status, aliases, metadata)
          VALUES (${owner}, ${j.project_id}, ${type}, ${f.titulo.trim().slice(0, 200)}, ${f.resumo ?? null}, ${tx.json(body as never)}, 'draft', ${aliases}, ${tx.json({ origem: `Arquivista — ${chap}` } as never)})`;
        counts.novas++;
      }

      for (const i of b.atualizacoes) {
        const a = p.atualizacoes[i]; if (!a) continue;
        const e = await findEntry(a.ficha);
        if (!e) { counts.ignoradas++; continue; }
        const body = e.body?.type === "doc" && Array.isArray(e.body.content) ? e.body : { type: "doc", content: [] as unknown[] };
        const next = { ...body, content: [...(body.content ?? []), para(chap, a.nota)] };
        await tx`UPDATE entries SET body = ${tx.json(next as never)}, updated_at = now() WHERE id = ${e.id}`;
        counts.atualizacoes++;
      }

      for (const i of b.eventos) {
        const ev = p.eventos[i]; if (!ev) continue;
        const body = { type: "doc", content: [para("Capítulo", chap), ...(ev.descricao ? [{ type: "paragraph", content: [{ type: "text", text: ev.descricao }] }] : [])] };
        const [created] = await tx`INSERT INTO entries (user_id, project_id, type, title, summary, body, status, metadata)
          VALUES (${owner}, ${j.project_id}, 'event', ${ev.titulo.trim().slice(0, 200)}, ${ev.descricao ?? null}, ${tx.json(body as never)}, 'draft',
                  ${tx.json({ quando: ev.quando ?? null, capitulo: chap, origem: "Arquivista" } as never)})
          RETURNING id`;
        for (const name of ev.participantes ?? []) {
          const pe = await findEntry(String(name));
          if (pe) await tx`INSERT INTO relationships (project_id, source_id, target_id, type, label) VALUES (${j.project_id}, ${pe.id}, ${created.id}, 'participa_de', 'participa de')`;
        }
        counts.eventos++;
      }
      // continuidade: estado de cada personagem no fim do capítulo, quem descobriu qual segredo, promessas plantadas/pagas
      const cap = Number(p.capitulo) || 0;
      if (b.estados && cap) for (const e of p.estados ?? []) {
        await tx`INSERT INTO char_states (project_id, name, chapter_number, location, physical, emotional, power, items, knows, source)
          VALUES (${j.project_id}, ${String(e.personagem).slice(0, 120)}, ${cap}, ${e.onde ?? ""}, ${e.fisico ?? ""}, ${e.emocional ?? ""}, ${e.poder ?? ""}, ${e.itens ?? ""}, ${e.sabe ?? ""}, 'arquivista')
          ON CONFLICT (project_id, lower(name), chapter_number) DO UPDATE SET location = EXCLUDED.location, physical = EXCLUDED.physical, emotional = EXCLUDED.emotional,
            power = EXCLUDED.power, items = EXCLUDED.items, knows = EXCLUDED.knows, source = 'arquivista', updated_at = now()`;
        counts.estados++;
      }
      if (b.revelacoes && cap) for (const rv of p.revelacoes ?? []) {
        const [sct] = await tx`SELECT id, known_by FROM story_secrets WHERE project_id = ${j.project_id} AND lower(title) = lower(${rv.segredo})`;
        if (!sct) { counts.ignoradas++; continue; }
        if (/^leitor$/i.test(String(rv.quem).trim())) await tx`UPDATE story_secrets SET status = 'revelado', reader_learns = coalesce(reader_learns, ${cap}), updated_at = now() WHERE id = ${sct.id}`;
        else {
          const kb = (sct.known_by as { nome: string; desde: number }[]) ?? [];
          if (!kb.some((k) => k.nome.toLowerCase() === String(rv.quem).toLowerCase())) {
            await tx`UPDATE story_secrets SET known_by = ${tx.json([...kb, { nome: String(rv.quem).slice(0, 120), desde: cap }] as never)}, updated_at = now() WHERE id = ${sct.id}`;
          }
        }
        counts.revelacoes++;
      }
      if (b.promessas && cap) for (const pr of p.promessas ?? []) {
        const [row] = await tx`SELECT id FROM story_promises WHERE project_id = ${j.project_id} AND lower(title) = lower(${pr.titulo})`;
        if (!row) { counts.ignoradas++; continue; }
        if (pr.acao === "paga") await tx`UPDATE story_promises SET status = 'paga', payoff_chapter = ${cap}, updated_at = now() WHERE id = ${row.id}`;
        else await tx`UPDATE story_promises SET planted_chapter = coalesce(planted_chapter, ${cap}), updated_at = now() WHERE id = ${row.id}`;
        counts.promessas++;
      }
      await tx`UPDATE chapter_jobs SET archive = archive || ${tx.json({ status: "applied", applied: counts } as never)}, updated_at = now() WHERE id = ${id}`;
    });
    return { applied: counts };
  });
}
