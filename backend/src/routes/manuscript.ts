// Manuscrito: livros → partes → capítulos → cenas, com texto rico, versões e metadados de cena.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError, requireProject } from "../lib/guard";

type Kind = "part" | "chapter" | "scene";
const KINDS = ["part", "chapter", "scene"] as const;
const STATUSES = ["idea", "draft", "revision", "final"] as const;

// quem pode ser filho de quem (null = raiz do livro)
const ALLOWED_PARENT: Record<Kind, (Kind | null)[]> = {
  part: [null],
  chapter: [null, "part"],
  scene: ["chapter"],
};

const AUTO_VERSION_EVERY_MS = 10 * 60 * 1000;

// ── texto de um doc Tiptap: blocos separados por quebra de linha ──
const INLINE_BLOCKS = new Set(["paragraph", "heading", "codeBlock"]);
export function docText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (typeof n.text === "string") return n.text;
  if (n.type === "hardBreak") return "\n";
  if (!Array.isArray(n.content)) return "";
  const kids = n.content.map(docText);
  return INLINE_BLOCKS.has(n.type ?? "") ? kids.join("") : kids.filter(Boolean).join("\n");
}
export const countWords = (t: string) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

// paragrafa texto puro num doc Tiptap
export function textToDoc(text: string) {
  const paras = text.replace(/\r\n/g, "\n").split(/\n+/).map((s) => s.trim()).filter(Boolean);
  return paras.length ? { type: "doc", content: paras.map((p) => ({ type: "paragraph", content: [{ type: "text", text: p }] })) } : {};
}

const LIGHT = sql`id, book_id AS "bookId", parent_id AS "parentId", kind, title, position, status, summary,
  word_count AS "wordCount", word_target AS "wordTarget", pov_entry_id AS "povEntryId",
  location_entry_id AS "locationEntryId", story_time AS "storyTime", updated_at AS "updatedAt"`;

async function requireNode(userId: string, nodeId: string) {
  const [n] = await sql`
    SELECT n.id, n.project_id AS "projectId", n.book_id AS "bookId", n.parent_id AS "parentId", n.kind, n.body
    FROM manuscript_nodes n JOIN projects p ON p.id = n.project_id
    WHERE n.id = ${nodeId} AND p.user_id = ${userId}`;
  if (!n) throw httpError(404, "node_not_found");
  return n as { id: string; projectId: string; bookId: string; parentId: string | null; kind: Kind; body: unknown };
}

async function requireBook(userId: string, bookId: string) {
  const [b] = await sql`SELECT b.id, b.project_id AS "projectId" FROM books b JOIN projects p ON p.id = b.project_id WHERE b.id = ${bookId} AND p.user_id = ${userId}`;
  if (!b) throw httpError(404, "book_not_found");
  return b as { id: string; projectId: string };
}

async function parentKind(parentId: string | null, bookId: string): Promise<Kind | null> {
  if (!parentId) return null;
  const [p] = await sql`SELECT kind, book_id FROM manuscript_nodes WHERE id = ${parentId}`;
  if (!p) throw httpError(400, "parent_not_found");
  if (p.book_id !== bookId) throw httpError(400, "parent_in_other_book");
  return p.kind as Kind;
}

const KIND_PT: Record<Kind, string> = { part: "uma parte", chapter: "um capítulo", scene: "uma cena" };
function assertParent(kind: Kind, pk: Kind | null) {
  if (!ALLOWED_PARENT[kind].includes(pk)) {
    const where = pk ? `dentro de ${KIND_PT[pk]}` : "direto no livro";
    const who = { part: "Uma parte", chapter: "Um capítulo", scene: "Uma cena" }[kind];
    throw httpError(400, `${who} não pode ficar ${where}`);
  }
}

// primeira abertura: cria o "Livro 1" e traz os capítulos/cenas que hoje são fichas
async function initManuscript(projectId: string) {
  await sql.begin(async (tx) => {
    const [p] = await tx`SELECT manuscript_initialized FROM projects WHERE id = ${projectId} FOR UPDATE`;
    if (!p || p.manuscript_initialized) return;
    const [book] = await tx`INSERT INTO books (project_id, title) VALUES (${projectId}, 'Livro 1') RETURNING id`;

    const chapters = await tx`
      SELECT id, title, summary, body FROM entries
      WHERE project_id = ${projectId} AND type = 'chapter'
      ORDER BY NULLIF(regexp_replace(coalesce(metadata->>'numero', ''), '\\D', '', 'g'), '')::int NULLS LAST, created_at`;
    const nodeByEntry = new Map<string, string>();
    let pos = 0;
    for (const c of chapters) {
      const text = docText(c.body);
      const [n] = await tx`
        INSERT INTO manuscript_nodes (project_id, book_id, kind, title, position, summary, body, body_text, word_count, legacy_entry_id)
        VALUES (${projectId}, ${book.id}, 'chapter', ${c.title}, ${pos++}, ${c.summary}, ${tx.json(c.body ?? {})}, ${text}, ${countWords(text)}, ${c.id})
        RETURNING id`;
      nodeByEntry.set(c.id, n.id);
    }

    const scenes = await tx`
      SELECT e.id, e.title, e.summary, e.body,
             (SELECT m.container_id FROM memberships m JOIN entries c ON c.id = m.container_id
              WHERE m.member_id = e.id AND c.type = 'chapter' LIMIT 1) AS chapter_entry
      FROM entries e WHERE e.project_id = ${projectId} AND e.type = 'scene' ORDER BY e.created_at`;
    let loose: string | null = null;
    const scenePos = new Map<string, number>();
    for (const s of scenes) {
      let parent = s.chapter_entry ? nodeByEntry.get(s.chapter_entry) ?? null : null;
      if (!parent) {
        if (!loose) {
          const [n] = await tx`INSERT INTO manuscript_nodes (project_id, book_id, kind, title, position) VALUES (${projectId}, ${book.id}, 'chapter', 'Cenas avulsas', ${pos++}) RETURNING id`;
          loose = n.id as string;
        }
        parent = loose;
      }
      const sp = scenePos.get(parent) ?? 0;
      scenePos.set(parent, sp + 1);
      const text = docText(s.body);
      await tx`
        INSERT INTO manuscript_nodes (project_id, book_id, parent_id, kind, title, position, summary, body, body_text, word_count, legacy_entry_id)
        VALUES (${projectId}, ${book.id}, ${parent}, 'scene', ${s.title}, ${sp}, ${s.summary}, ${tx.json(s.body ?? {})}, ${text}, ${countWords(text)}, ${s.id})`;
    }
    await tx`UPDATE projects SET manuscript_initialized = true WHERE id = ${projectId}`;
  });
}

const nodeCreate = z.object({
  bookId: z.string().uuid(),
  parentId: z.string().uuid().nullable().optional(),
  kind: z.enum(KINDS),
  title: z.string().max(300).optional(),
});

const nodePatch = z.object({
  title: z.string().max(300).optional(),
  status: z.enum(STATUSES).optional(),
  summary: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  body: z.record(z.any()).optional(),
  wordTarget: z.number().int().min(0).max(1_000_000).nullable().optional(),
  povEntryId: z.string().uuid().nullable().optional(),
  locationEntryId: z.string().uuid().nullable().optional(),
  storyTime: z.string().max(200).nullable().optional(),
});

export async function manuscriptRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  // árvore completa (sem os textos) + livros
  app.get("/projects/:pid/manuscript", async (req) => {
    const { pid } = req.params as { pid: string };
    const project = await requireProject(req.user.sub, pid);
    await initManuscript(project.id);
    const books = await sql`SELECT id, title, subtitle, position FROM books WHERE project_id = ${pid} ORDER BY position, created_at`;
    const nodes = await sql`SELECT ${LIGHT} FROM manuscript_nodes WHERE project_id = ${pid} ORDER BY position, created_at`;
    return { books, nodes };
  });

  // ── livros ──
  app.post("/projects/:pid/books", async (req, reply) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const { title, subtitle } = z.object({ title: z.string().min(1).max(200), subtitle: z.string().max(300).optional() }).parse(req.body);
    const [{ next }] = await sql`SELECT coalesce(max(position) + 1, 0) AS next FROM books WHERE project_id = ${pid}`;
    const [book] = await sql`INSERT INTO books (project_id, title, subtitle, position) VALUES (${pid}, ${title}, ${subtitle ?? null}, ${next}) RETURNING id, title, subtitle, position`;
    await sql`UPDATE projects SET manuscript_initialized = true WHERE id = ${pid}`;
    return reply.code(201).send({ book });
  });

  app.patch("/books/:id", async (req) => {
    const { id } = req.params as { id: string };
    await requireBook(req.user.sub, id);
    const b = z.object({ title: z.string().min(1).max(200).optional(), subtitle: z.string().max(300).nullable().optional(), position: z.number().int().optional() }).parse(req.body);
    const set: Record<string, unknown> = {};
    if (b.title !== undefined) set.title = b.title;
    if (b.subtitle !== undefined) set.subtitle = b.subtitle;
    if (b.position !== undefined) set.position = b.position;
    if (!Object.keys(set).length) throw httpError(400, "nothing_to_update");
    const [book] = await sql`UPDATE books SET ${sql(set)} WHERE id = ${id} RETURNING id, title, subtitle, position`;
    return { book };
  });

  app.delete("/books/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    await requireBook(req.user.sub, id);
    await sql`DELETE FROM books WHERE id = ${id}`;
    return reply.code(204).send();
  });

  // ── nós (parte / capítulo / cena) ──
  app.post("/projects/:pid/manuscript/nodes", async (req, reply) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const b = nodeCreate.parse(req.body);
    const book = await requireBook(req.user.sub, b.bookId);
    if (book.projectId !== pid) throw httpError(400, "book_outside_project");
    const parentId = b.parentId ?? null;
    assertParent(b.kind, await parentKind(parentId, b.bookId));
    const [{ next }] = parentId
      ? await sql`SELECT coalesce(max(position) + 1, 0) AS next FROM manuscript_nodes WHERE parent_id = ${parentId}`
      : await sql`SELECT coalesce(max(position) + 1, 0) AS next FROM manuscript_nodes WHERE book_id = ${b.bookId} AND parent_id IS NULL`;
    const fallback = { part: "Nova parte", chapter: "Novo capítulo", scene: "Nova cena" }[b.kind];
    const [node] = await sql`
      INSERT INTO manuscript_nodes (project_id, book_id, parent_id, kind, title, position)
      VALUES (${pid}, ${b.bookId}, ${parentId}, ${b.kind}, ${b.title?.trim() || fallback}, ${next})
      RETURNING ${LIGHT}`;
    return reply.code(201).send({ node });
  });

  app.get("/manuscript/nodes/:id", async (req) => {
    const { id } = req.params as { id: string };
    await requireNode(req.user.sub, id);
    const [node] = await sql`SELECT ${LIGHT}, body, notes, created_at AS "createdAt" FROM manuscript_nodes WHERE id = ${id}`;
    return { node };
  });

  app.patch("/manuscript/nodes/:id", async (req) => {
    const { id } = req.params as { id: string };
    const current = await requireNode(req.user.sub, id);
    const b = nodePatch.parse(req.body);
    const set: Record<string, unknown> = {};
    if (b.title !== undefined) set.title = b.title;
    if (b.status !== undefined) set.status = b.status;
    if (b.summary !== undefined) set.summary = b.summary;
    if (b.notes !== undefined) set.notes = b.notes;
    if (b.wordTarget !== undefined) set.word_target = b.wordTarget;
    if (b.storyTime !== undefined) set.story_time = b.storyTime;
    for (const [k, col] of [["povEntryId", "pov_entry_id"], ["locationEntryId", "location_entry_id"]] as const) {
      const v = b[k];
      if (v === undefined) continue;
      if (v) {
        const [ok] = await sql`SELECT 1 FROM entries WHERE id = ${v} AND project_id = ${current.projectId}`;
        if (!ok) throw httpError(400, "entry_outside_project");
      }
      set[col] = v;
    }
    let text: string | null = null;
    if (b.body !== undefined) {
      text = docText(b.body);
      set.body = sql.json(b.body as never);
      set.body_text = text;
      set.word_count = countWords(text);
    }
    if (!Object.keys(set).length) throw httpError(400, "nothing_to_update");

    const [node] = await sql`UPDATE manuscript_nodes SET ${sql(set)} WHERE id = ${id} RETURNING ${LIGHT}`;

    // versão automática no máximo a cada 10 min de edição
    if (b.body !== undefined && text && text.trim()) {
      const [last] = await sql`SELECT created_at FROM manuscript_versions WHERE node_id = ${id} ORDER BY created_at DESC LIMIT 1`;
      if (!last || Date.now() - new Date(last.created_at).getTime() > AUTO_VERSION_EVERY_MS) {
        await sql`INSERT INTO manuscript_versions (node_id, body, word_count, auto) VALUES (${id}, ${sql.json(b.body as never)}, ${countWords(text)}, true)`;
      }
    }
    return { node };
  });

  // mover/reordenar: novo pai (ou raiz do livro) e posição entre os irmãos
  app.post("/manuscript/nodes/:id/move", async (req) => {
    const { id } = req.params as { id: string };
    const node = await requireNode(req.user.sub, id);
    const b = z.object({ bookId: z.string().uuid().optional(), parentId: z.string().uuid().nullable(), index: z.number().int().min(0) }).parse(req.body);
    const bookId = b.bookId ?? node.bookId;
    if (bookId !== node.bookId) {
      const book = await requireBook(req.user.sub, bookId);
      if (book.projectId !== node.projectId) throw httpError(400, "book_outside_project");
    }
    assertParent(node.kind, await parentKind(b.parentId, bookId));

    await sql.begin(async (tx) => {
      const siblings = b.parentId
        ? await tx`SELECT id FROM manuscript_nodes WHERE parent_id = ${b.parentId} AND id <> ${id} ORDER BY position, created_at`
        : await tx`SELECT id FROM manuscript_nodes WHERE book_id = ${bookId} AND parent_id IS NULL AND id <> ${id} ORDER BY position, created_at`;
      const order = siblings.map((s) => s.id as string);
      order.splice(Math.min(b.index, order.length), 0, id);
      await tx`UPDATE manuscript_nodes SET parent_id = ${b.parentId}, book_id = ${bookId} WHERE id = ${id}`;
      for (let i = 0; i < order.length; i++) await tx`UPDATE manuscript_nodes SET position = ${i} WHERE id = ${order[i]}`;
      if (bookId !== node.bookId) {
        await tx`
          WITH RECURSIVE sub AS (SELECT id FROM manuscript_nodes WHERE parent_id = ${id}
                                 UNION ALL SELECT n.id FROM manuscript_nodes n JOIN sub ON n.parent_id = sub.id)
          UPDATE manuscript_nodes SET book_id = ${bookId} WHERE id IN (SELECT id FROM sub)`;
      }
    });
    return { ok: true };
  });

  app.delete("/manuscript/nodes/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    await requireNode(req.user.sub, id);
    await sql`DELETE FROM manuscript_nodes WHERE id = ${id}`;
    return reply.code(204).send();
  });

  // ── versões ──
  app.get("/manuscript/nodes/:id/versions", async (req) => {
    const { id } = req.params as { id: string };
    await requireNode(req.user.sub, id);
    const versions = await sql`SELECT id, label, auto, word_count AS "wordCount", created_at AS "createdAt" FROM manuscript_versions WHERE node_id = ${id} ORDER BY created_at DESC LIMIT 100`;
    return { versions };
  });

  app.post("/manuscript/nodes/:id/versions", async (req, reply) => {
    const { id } = req.params as { id: string };
    await requireNode(req.user.sub, id);
    const { label } = z.object({ label: z.string().max(200).optional() }).parse(req.body ?? {});
    const [v] = await sql`
      INSERT INTO manuscript_versions (node_id, body, word_count, label, auto)
      SELECT id, body, word_count, ${label ?? null}, false FROM manuscript_nodes WHERE id = ${id}
      RETURNING id, label, auto, word_count AS "wordCount", created_at AS "createdAt"`;
    return reply.code(201).send({ version: v });
  });

  app.get("/manuscript/versions/:vid", async (req) => {
    const { vid } = req.params as { vid: string };
    const [v] = await sql`SELECT id, node_id AS "nodeId", body, label, word_count AS "wordCount", created_at AS "createdAt" FROM manuscript_versions WHERE id = ${vid}`;
    if (!v) throw httpError(404, "version_not_found");
    await requireNode(req.user.sub, v.nodeId);
    return { version: v };
  });

  // restaurar: guarda o texto atual como versão e volta ao escolhido
  app.post("/manuscript/versions/:vid/restore", async (req) => {
    const { vid } = req.params as { vid: string };
    const [v] = await sql`SELECT node_id, body, created_at FROM manuscript_versions WHERE id = ${vid}`;
    if (!v) throw httpError(404, "version_not_found");
    await requireNode(req.user.sub, v.node_id);
    const text = docText(v.body);
    await sql.begin(async (tx) => {
      await tx`INSERT INTO manuscript_versions (node_id, body, word_count, label, auto)
               SELECT id, body, word_count, 'antes de restaurar', false FROM manuscript_nodes WHERE id = ${v.node_id}`;
      await tx`UPDATE manuscript_nodes SET body = ${tx.json(v.body)}, body_text = ${text}, word_count = ${countWords(text)} WHERE id = ${v.node_id}`;
    });
    const [node] = await sql`SELECT ${LIGHT}, body, notes FROM manuscript_nodes WHERE id = ${v.node_id}`;
    return { node };
  });

  // ── busca no manuscrito ──
  app.get("/projects/:pid/manuscript/search", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const { q } = z.object({ q: z.string().min(2).max(200) }).parse(req.query);
    const rows = await sql`
      SELECT id, kind, title, book_id AS "bookId",
             substr(body_text, greatest(1, strpos(lower(body_text), lower(${q})) - 60), 160) AS trecho
      FROM manuscript_nodes WHERE project_id = ${pid} AND body_text ILIKE ${"%" + q + "%"}
      ORDER BY updated_at DESC LIMIT 50`;
    return { results: rows };
  });
}
