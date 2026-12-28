// Importação de histórias e Manuscrito: converter Markdown ↔ documento do editor, gravar fichas e capítulos.
// Separado do server.mjs para o arquivo caber nos limites de envio; recebe o banco e a IA do servidor.
export function makeStory({ sql, ai, AI_MODELS, aiReady }) {
  const norm = (s) => String(s ?? "").trim().toLowerCase();
const cleanAliases = (list, title) => {
  const seen = new Set([norm(title)]);
  const out = [];
  for (const x of list ?? []) { const v = String(x).trim().replace(/\s+/g, " "); if (v && !seen.has(norm(v))) { seen.add(norm(v)); out.push(v); } }
  return out.slice(0, 50);
};

function slugify(name) {
  return (
    name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 60) || "world"
  );
}

async function resolveOwner(email) {
  if (email) {
    const [u] = await sql`SELECT id, email FROM users WHERE email = ${email}`;
    if (!u) throw new Error(`usuário ${email} não encontrado`);
    return u;
  }
  const us = await sql`SELECT id, email FROM users ORDER BY created_at LIMIT 2`;
  if (us.length === 1) return us[0];
  if (!us.length) throw new Error("não há usuários no Loregrid — crie uma conta no site primeiro");
  throw new Error("há mais de um usuário: informe owner_email");
}

// ── Markdown simples → documento Tiptap (StarterKit) ──
function inlineToNodes(text) {
  const nodes = [];
  const re = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push({ type: "text", text: text.slice(last, m.index) });
    const tok = m[0];
    const bold = tok.startsWith("**") || tok.startsWith("__");
    const inner = bold ? tok.slice(2, -2) : tok.slice(1, -1);
    if (inner) nodes.push({ type: "text", text: inner, marks: [{ type: bold ? "bold" : "italic" }] });
    last = m.index + tok.length;
  }
  if (last < text.length) nodes.push({ type: "text", text: text.slice(last) });
  return nodes.filter((n) => n.text);
}

function mdToDoc(md) {
  const content = [];
  let list = null;
  for (const raw of String(md ?? "").replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (/^(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:—\s*){3,}|#{3,}\s*)$/.test(line) && !/^#{3,}\s+\S/.test(line)) { list = null; content.push({ type: "horizontalRule" }); continue; }
    const li = line.match(/^[-*•]\s+(.*)$/);
    if (li) {
      if (!list) { list = { type: "bulletList", content: [] }; content.push(list); }
      list.content.push({ type: "listItem", content: [{ type: "paragraph", content: inlineToNodes(li[1]) }] });
      continue;
    }
    list = null;
    if (!line) continue;
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) { content.push({ type: "heading", attrs: { level: Math.max(2, h[1].length) }, content: inlineToNodes(h[2]) }); continue; }
    content.push({ type: "paragraph", content: inlineToNodes(line) });
  }
  return content.length ? { type: "doc", content } : {};
}

const docEmpty = (d) => !d || !Array.isArray(d.content) || d.content.length === 0;
function appendDoc(oldDoc, newDoc) {
  if (docEmpty(newDoc)) return oldDoc ?? {};
  if (docEmpty(oldDoc)) return newDoc;
  return { type: "doc", content: [...oldDoc.content, { type: "horizontalRule" }, ...newDoc.content] };
}

async function addTag(tx, projectId, entryId, name) {
  const n = String(name).trim();
  if (!n) return false;
  let [t] = await tx`SELECT id FROM tags WHERE project_id = ${projectId} AND lower(name) = ${norm(n)}`;
  if (!t) [t] = await tx`INSERT INTO tags (project_id, name) VALUES (${projectId}, ${n}) RETURNING id`;
  const r = await tx`INSERT INTO entry_tags (entry_id, tag_id) VALUES (${entryId}, ${t.id}) ON CONFLICT DO NOTHING`;
  return r.count > 0;
}

async function upsertAttr(tx, projectId, entryId, key, value) {
  const s = String(value);
  const num = typeof value === "number" ? value : /^-?\d+([.,]\d+)?$/.test(s.trim()) ? Number(s.trim().replace(",", ".")) : null;
  await tx`INSERT INTO attributes (project_id, entry_id, key, value, value_num) VALUES (${projectId}, ${entryId}, ${key}, ${s}, ${num})
           ON CONFLICT (entry_id, key) DO UPDATE SET value = EXCLUDED.value, value_num = EXCLUDED.value_num`;
}

const NEW_REL_TYPES_HINT = ["aliado_de", "inimigo_de", "pai_de", "mae_de", "casado_com", "governa", "pertence_a", "aparece_em"];

async function loreImport(a) {
  const mode = a.on_existing ?? "fill";
  const report = {
    modo: mode, simulacao: !!a.dry_run,
    fichas: { criadas: [], atualizadas: [], sem_mudanca: [] },
    relacoes_criadas: 0, hierarquia_criada: 0, eventos_criados: 0, tags_ligadas: 0, atributos: 0,
    nao_resolvidos: [], avisos: [],
  };
  const touched = new Set();

  try {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL statement_timeout = 120000`;
      const [proj] = await tx`SELECT id, user_id, name FROM projects WHERE id = ${a.project_id}`;
      if (!proj) throw new Error("projeto não encontrado");
      report.mundo = proj.name;

      let [board] = await tx`SELECT id FROM boards WHERE project_id = ${proj.id} ORDER BY created_at LIMIT 1`;
      if (!board) [board] = await tx`INSERT INTO boards (project_id, name) VALUES (${proj.id}, 'Main') RETURNING id`;
      const nodes = await tx`SELECT id, entry_id FROM board_nodes WHERE board_id = ${board.id}`;
      const nodeByEntry = new Map(nodes.filter((n) => n.entry_id).map((n) => [n.entry_id, n.id]));
      let gridIdx = nodes.length;

      const existing = await tx`SELECT id, title, type, summary, body, metadata, status, importance, aliases FROM entries WHERE project_id = ${proj.id}`;
      const byTitle = new Map();
      for (const e of existing) if (!byTitle.has(norm(e.title))) byTitle.set(norm(e.title), e);

      // 1) fichas
      const seen = new Set();
      for (const it of a.entries ?? []) {
        const key = norm(it.title);
        if (seen.has(key)) { report.avisos.push(`ficha repetida no pedido, usei a primeira: "${it.title}"`); continue; }
        seen.add(key);
        const ex = byTitle.get(key);
        const bodyDoc = it.body ? mdToDoc(it.body) : null;
        let entryId;

        if (!ex) {
          const [row] = await tx`
            INSERT INTO entries (user_id, project_id, type, title, summary, body, status, importance, metadata, aliases)
            VALUES (${proj.user_id}, ${proj.id}, ${it.type}, ${it.title.trim()}, ${it.summary ?? null},
                    ${tx.json(bodyDoc ?? {})}, ${it.status ?? a.default_status ?? "draft"}, ${it.importance ?? 0}, ${tx.json(it.metadata ?? {})},
                    ${cleanAliases(it.aliases, it.title)})
            RETURNING id, title, type, summary, body, metadata, status, importance, aliases`;
          byTitle.set(key, row);
          entryId = row.id;
          report.fichas.criadas.push(`[${it.type}] ${row.title}`);
          touched.add(entryId);
        } else {
          entryId = ex.id;
          if (ex.type !== it.type) report.avisos.push(`"${ex.title}" já existe como ${ex.type}; mantive o tipo existente (pedido: ${it.type})`);
          if (mode !== "skip") {
            const set = {};
            const fillOnly = mode === "fill" || mode === "append";
            if (it.summary && (!fillOnly || !ex.summary)) set.summary = it.summary;
            if (bodyDoc && !docEmpty(bodyDoc)) {
              if (mode === "overwrite" || docEmpty(ex.body)) set.body = bodyDoc;
              else if (mode === "append") set.body = appendDoc(ex.body, bodyDoc);
            }
            if (it.metadata) {
              const md = { ...(ex.metadata ?? {}) };
              let changed = false;
              for (const [k, v] of Object.entries(it.metadata)) {
                if (v == null || String(v).trim() === "") continue;
                if (mode === "overwrite" || md[k] == null || String(md[k]).trim() === "") { if (md[k] !== v) { md[k] = v; changed = true; } }
              }
              if (changed) set.metadata = md;
            }
            if (it.status && (mode === "overwrite" || ex.status === "draft") && it.status !== ex.status) set.status = it.status;
            if (it.importance != null && (mode === "overwrite" || !ex.importance) && it.importance !== ex.importance) set.importance = it.importance;
            if (it.aliases?.length) {
              const merged = cleanAliases([...(ex.aliases ?? []), ...it.aliases], ex.title);
              if (merged.length !== (ex.aliases ?? []).length) set.aliases = merged;
            }
            if (Object.keys(set).length) {
              const ser = { ...set };
              if (ser.body) ser.body = tx.json(ser.body);
              if (ser.metadata) ser.metadata = tx.json(ser.metadata);
              await tx`UPDATE entries SET ${tx(ser, ...Object.keys(ser))} WHERE id = ${entryId}`;
              report.fichas.atualizadas.push(`${ex.title} (${Object.keys(set).join(", ")})`);
              touched.add(entryId);
            } else report.fichas.sem_mudanca.push(ex.title);
          } else report.fichas.sem_mudanca.push(ex.title);
        }

        if (mode !== "skip" || !ex) {
          for (const t of it.tags ?? []) if (await addTag(tx, proj.id, entryId, t)) report.tags_ligadas++;
          for (const [k, v] of Object.entries(it.attributes ?? {})) { await upsertAttr(tx, proj.id, entryId, k, v); report.atributos++; }
        }

        if (!nodeByEntry.has(entryId)) {
          const col = gridIdx % 5, row = Math.floor(gridIdx / 5);
          const [n] = await tx`INSERT INTO board_nodes (project_id, board_id, entry_id, kind, x, y) VALUES (${proj.id}, ${board.id}, ${entryId}, 'card', ${60 + col * 240}, ${60 + row * 150}) RETURNING id`;
          nodeByEntry.set(entryId, n.id);
          gridIdx++;
        }
      }

      const idOf = (title, ctx) => {
        const e = byTitle.get(norm(title));
        if (!e) report.nao_resolvidos.push(`${ctx}: ficha "${title}" não existe`);
        return e?.id;
      };

      // 2) hierarquia
      const addMembership = async (container, member, role, ctx) => {
        const c = idOf(container, ctx), m = idOf(member, ctx);
        if (!c || !m) return;
        if (c === m) { report.avisos.push(`${ctx}: "${container}" não pode conter a si mesmo`); return; }
        const r = await tx`INSERT INTO memberships (project_id, container_id, member_id, role) VALUES (${proj.id}, ${c}, ${m}, ${role ?? null}) ON CONFLICT DO NOTHING`;
        report.hierarquia_criada += r.count;
      };
      for (const ms of a.memberships ?? []) await addMembership(ms.container, ms.member, ms.role, "hierarquia");

      // 3) relações (+ seta no canvas, como o importador do app)
      const edges = await tx`SELECT source_node_id, target_node_id, label FROM board_edges WHERE board_id = ${board.id}`;
      const edgeKey = (s, t, l) => `${s}|${t}|${l}`;
      const edgeSet = new Set(edges.map((e) => edgeKey(e.source_node_id, e.target_node_id, e.label)));
      for (const rel of a.relationships ?? []) {
        const type = String(rel.type).trim().toLowerCase().replace(/\s+/g, "_");
        if (type === "contem" || type === "contém") { await addMembership(rel.source, rel.target, rel.label, "relação contem"); continue; }
        const s = idOf(rel.source, "relação"), t = idOf(rel.target, "relação");
        if (!s || !t) continue;
        if (s === t) { report.avisos.push(`relação de "${rel.source}" com ela mesma ignorada`); continue; }
        if (!NEW_REL_TYPES_HINT.includes(type)) report.avisos.push(`tipo de relação "${type}" não está no menu do app (aparece como texto)`);
        const r = await tx`INSERT INTO relationships (project_id, source_id, target_id, type, label) VALUES (${proj.id}, ${s}, ${t}, ${type}, ${rel.label ?? null}) ON CONFLICT DO NOTHING RETURNING id`;
        report.relacoes_criadas += r.length;
        const sn = nodeByEntry.get(s), tn = nodeByEntry.get(t);
        if (r.length && sn && tn && !edgeSet.has(edgeKey(sn, tn, type))) {
          await tx`INSERT INTO board_edges (project_id, board_id, source_node_id, target_node_id, relationship_id, label) VALUES (${proj.id}, ${board.id}, ${sn}, ${tn}, ${r[0].id}, ${type})`;
          edgeSet.add(edgeKey(sn, tn, type));
        }
      }

      // 4) linha do tempo
      for (const ev of a.timeline ?? []) {
        const [dup] = await tx`SELECT id FROM timeline_events WHERE project_id = ${proj.id} AND lower(trim(title)) = ${norm(ev.title)} AND start_value = ${ev.year}`;
        if (dup) { report.avisos.push(`evento "${ev.title}" (ano ${ev.year}) já existe`); continue; }
        const main = ev.entry ? idOf(ev.entry, `evento "${ev.title}"`) : null;
        const [row] = await tx`
          INSERT INTO timeline_events (project_id, entry_id, title, description, start_value, end_value, end_struct, importance, color)
          VALUES (${proj.id}, ${main ?? null}, ${ev.title}, ${ev.description ?? null}, ${ev.year}, ${ev.end_year ?? null},
                  ${ev.end_year != null ? tx.json({}) : null}, ${ev.importance ?? 0}, ${ev.color ?? null}) RETURNING id`;
        for (const p of ev.participants ?? []) {
          const pid = idOf(p, `evento "${ev.title}"`);
          if (pid && pid !== main) await tx`INSERT INTO timeline_event_entries (event_id, entry_id) VALUES (${row.id}, ${pid}) ON CONFLICT DO NOTHING`;
        }
        report.eventos_criados++;
      }

      if (a.dry_run) throw Object.assign(new Error("__dry_run__"), { dry: true });
    });
  } catch (e) {
    if (!e?.dry) throw e;
  }

  // 5) embeddings (opcional, fora da transação)
  if (a.embed && !a.dry_run && touched.size) {
    if (!aiReady) report.avisos.push("embed pedido, mas OPENROUTER_API_KEY não está configurada no mcp");
    else {
      let n = 0;
      for (const id of touched) {
        const [r] = await sql`SELECT title, summary, body FROM entries WHERE id = ${id}`;
        const text = r && entryText(r);
        if (!text) continue;
        try {
          const e = await ai("/embeddings", { model: AI_MODELS.embed, input: text.slice(0, 8000) });
          const vec = e.data?.[0]?.embedding;
          if (vec?.length === 1536) { await sql`UPDATE entries SET embedding = ${"[" + vec.join(",") + "]"}::vector WHERE id = ${id}`; n++; }
        } catch (err) { report.avisos.push(`embedding falhou em ${r.title}: ${String(err.message).slice(0, 120)}`); }
      }
      report.embeddings_gerados = n;
    }
  } else if (touched.size && !a.dry_run) {
    report.dica = "Fichas sem embedding ainda não aparecem na busca semântica/IA do app. Rode ai_reembed_entries (usa poucos créditos do OpenRouter) quando quiser.";
  }
  return report;
}

// ══ Manuscrito: helpers ═════════════════════════════════════════════════
const countWords = (t) => (String(t ?? "").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
const INLINE_BLOCKS = new Set(["paragraph", "heading", "codeBlock"]);
function docText(node) {
  if (!node || typeof node !== "object") return "";
  if (typeof node.text === "string") return node.text;
  if (node.type === "hardBreak") return "\n";
  if (!Array.isArray(node.content)) return "";
  const kids = node.content.map(docText);
  return INLINE_BLOCKS.has(node.type) ? kids.join("") : kids.filter(Boolean).join("\n");
}
function inlineMd(nodes) {
  return (nodes ?? []).map((n) => {
    if (n.type === "hardBreak") return "\n";
    let t = n.text ?? "";
    const marks = (n.marks ?? []).map((m) => m.type);
    if (marks.includes("bold")) t = `**${t}**`;
    if (marks.includes("italic")) t = `*${t}*`;
    return t;
  }).join("");
}
function docToMarkdown(doc) {
  if (!doc || !Array.isArray(doc.content)) return "";
  const out = [];
  for (const b of doc.content) {
    if (b.type === "heading") out.push(`${"#".repeat(Math.min(3, b.attrs?.level ?? 2))} ${inlineMd(b.content)}`);
    else if (b.type === "horizontalRule") out.push("* * *");
    else if (b.type === "bulletList" || b.type === "orderedList") (b.content ?? []).forEach((li, i) => out.push(`${b.type === "orderedList" ? `${i + 1}.` : "-"} ${docText(li).replace(/\n/g, " ")}`));
    else if (b.type === "blockquote") out.push(docText(b).split("\n").map((l) => `> ${l}`).join("\n"));
    else out.push(inlineMd(b.content));
  }
  return out.join("\n\n");
}

// mesma regra do app: na 1ª vez cria "Livro 1" e traz os capítulos/cenas que eram fichas
async function initManuscript(projectId) {
  await sql.begin(async (tx) => {
    const [p] = await tx`SELECT manuscript_initialized FROM projects WHERE id = ${projectId} FOR UPDATE`;
    if (!p) throw new Error("projeto não encontrado");
    if (p.manuscript_initialized) return;
    const [book] = await tx`INSERT INTO books (project_id, title) VALUES (${projectId}, 'Livro 1') RETURNING id`;
    const chapters = await tx`SELECT id, title, summary, body FROM entries WHERE project_id = ${projectId} AND type = 'chapter'
      ORDER BY NULLIF(regexp_replace(coalesce(metadata->>'numero', ''), '\\D', '', 'g'), '')::int NULLS LAST, created_at`;
    const byEntry = new Map();
    let pos = 0;
    for (const c of chapters) {
      const t = docText(c.body);
      const [n] = await tx`INSERT INTO manuscript_nodes (project_id, book_id, kind, title, position, summary, body, body_text, word_count, legacy_entry_id)
        VALUES (${projectId}, ${book.id}, 'chapter', ${c.title}, ${pos++}, ${c.summary}, ${tx.json(c.body ?? {})}, ${t}, ${countWords(t)}, ${c.id}) RETURNING id`;
      byEntry.set(c.id, n.id);
    }
    const scenes = await tx`SELECT e.id, e.title, e.summary, e.body,
      (SELECT m.container_id FROM memberships m JOIN entries c ON c.id = m.container_id WHERE m.member_id = e.id AND c.type = 'chapter' LIMIT 1) AS ch
      FROM entries e WHERE e.project_id = ${projectId} AND e.type = 'scene' ORDER BY e.created_at`;
    let loose = null;
    const sp = new Map();
    for (const s of scenes) {
      let parent = s.ch ? byEntry.get(s.ch) ?? null : null;
      if (!parent) {
        if (!loose) { const [n] = await tx`INSERT INTO manuscript_nodes (project_id, book_id, kind, title, position) VALUES (${projectId}, ${book.id}, 'chapter', 'Cenas avulsas', ${pos++}) RETURNING id`; loose = n.id; }
        parent = loose;
      }
      const i = sp.get(parent) ?? 0; sp.set(parent, i + 1);
      const t = docText(s.body);
      await tx`INSERT INTO manuscript_nodes (project_id, book_id, parent_id, kind, title, position, summary, body, body_text, word_count, legacy_entry_id)
        VALUES (${projectId}, ${book.id}, ${parent}, 'scene', ${s.title}, ${i}, ${s.summary}, ${tx.json(s.body ?? {})}, ${t}, ${countWords(t)}, ${s.id})`;
    }
    await tx`UPDATE projects SET manuscript_initialized = true WHERE id = ${projectId}`;
  });
}

async function manuscriptWrite(a) {
  await initManuscript(a.project_id);
  const report = { criados: [], atualizado: null, avisos: [] };
  await sql.begin(async (tx) => {
    // livro
    let book;
    if (a.book) [book] = await tx`SELECT id, title FROM books WHERE project_id = ${a.project_id} AND lower(trim(title)) = ${norm(a.book)} LIMIT 1`;
    else [book] = await tx`SELECT id, title FROM books WHERE project_id = ${a.project_id} ORDER BY position, created_at LIMIT 1`;
    if (!book) {
      const [{ next }] = await tx`SELECT coalesce(max(position) + 1, 0) AS next FROM books WHERE project_id = ${a.project_id}`;
      [book] = await tx`INSERT INTO books (project_id, title, position) VALUES (${a.project_id}, ${a.book ?? "Livro 1"}, ${next}) RETURNING id, title`;
      report.criados.push(`livro "${book.title}"`);
    }
    const findOrCreate = async (kind, title, parentId) => {
      const [hit] = parentId
        ? await tx`SELECT id, body FROM manuscript_nodes WHERE parent_id = ${parentId} AND kind = ${kind} AND lower(trim(title)) = ${norm(title)} LIMIT 1`
        : await tx`SELECT id, body FROM manuscript_nodes WHERE book_id = ${book.id} AND parent_id IS NULL AND kind = ${kind} AND lower(trim(title)) = ${norm(title)} LIMIT 1`;
      if (hit) return { ...hit, created: false };
      // capítulo pode já existir em outro lugar do livro (ex.: fora da parte) — reaproveita em vez de duplicar
      if (kind === "chapter") {
        const [elsewhere] = await tx`SELECT id, body FROM manuscript_nodes WHERE book_id = ${book.id} AND kind = 'chapter' AND lower(trim(title)) = ${norm(title)} LIMIT 1`;
        if (elsewhere) { report.avisos.push(`capítulo "${title}" já existia em outro ponto do livro; usei o existente`); return { ...elsewhere, created: false }; }
      }
      const [{ next }] = parentId
        ? await tx`SELECT coalesce(max(position) + 1, 0) AS next FROM manuscript_nodes WHERE parent_id = ${parentId}`
        : await tx`SELECT coalesce(max(position) + 1, 0) AS next FROM manuscript_nodes WHERE book_id = ${book.id} AND parent_id IS NULL`;
      const [n] = await tx`INSERT INTO manuscript_nodes (project_id, book_id, parent_id, kind, title, position) VALUES (${a.project_id}, ${book.id}, ${parentId}, ${kind}, ${title.trim()}, ${next}) RETURNING id, body`;
      report.criados.push(`${{ part: "parte", chapter: "capítulo", scene: "cena" }[kind]} "${title.trim()}"`);
      return { ...n, created: true };
    };
    const part = a.part ? await findOrCreate("part", a.part, null) : null;
    const chapter = await findOrCreate("chapter", a.chapter, part?.id ?? null);
    const target = a.scene ? await findOrCreate("scene", a.scene, chapter.id) : chapter;

    const set = {};
    if (a.body !== undefined && (a.mode ?? "replace") !== "keep") {
      const incoming = mdToDoc(a.body);
      const hadText = !docEmpty(target.body) && docText(target.body).trim();
      const doc = a.mode === "append" ? appendDoc(target.body, incoming) : incoming;
      if (hadText && a.mode !== "append") {
        await tx`INSERT INTO manuscript_versions (node_id, body, word_count, label, auto) VALUES (${target.id}, ${tx.json(target.body)}, ${countWords(docText(target.body))}, 'antes de gravar pelo Claude', false)`;
        report.avisos.push("o texto anterior foi guardado no histórico de versões");
      }
      const t = docText(doc);
      set.body = tx.json(doc); set.body_text = t; set.word_count = countWords(t);
    }
    if (a.summary !== undefined) set.summary = a.summary;
    if (a.status) set.status = a.status;
    if (a.story_time !== undefined) set.story_time = a.story_time;
    if (a.notes !== undefined) set.notes = a.notes;
    for (const [field, col] of [["pov", "pov_entry_id"], ["location", "location_entry_id"]]) {
      if (!a[field]) continue;
      const [e] = await tx`SELECT id FROM entries WHERE project_id = ${a.project_id} AND (lower(trim(title)) = ${norm(a[field])} OR ${norm(a[field])} = ANY (SELECT lower(x) FROM unnest(aliases) x)) LIMIT 1`;
      if (e) set[col] = e.id; else report.avisos.push(`ficha "${a[field]}" não encontrada para ${field === "pov" ? "ponto de vista" : "local"}`);
    }
    if (Object.keys(set).length) await tx`UPDATE manuscript_nodes SET ${tx(set, ...Object.keys(set))} WHERE id = ${target.id}`;
    const [n] = await tx`SELECT id, title, kind, word_count FROM manuscript_nodes WHERE id = ${target.id}`;
    report.atualizado = { id: n.id, titulo: n.title, tipo: { part: "parte", chapter: "capítulo", scene: "cena" }[n.kind], palavras: n.word_count };
    report.livro = book.title;
  });
  return report;
}

const LORE_GUIDE = `# Como importar uma história para o Loregrid

Fluxo recomendado
1. app_list_projects → escolha o mundo (ou lore_create_project para um novo).
2. lore_world_index(project_id) → veja as fichas que já existem e REUSE os mesmos títulos (a ligação é pelo título).
3. Leia a história e monte UMA chamada lore_import com entries + relationships + memberships + timeline.
   Para textos longos, divida em várias chamadas (ex.: por capítulo); fichas repetidas são reaproveitadas.
   Inclua os apelidos de cada ficha em "aliases" (ex.: Aldric → ["O Corvo", "Al"]): o Manuscrito sublinha esses nomes no texto.
4. O TEXTO da história (capítulos e cenas) vai para o Manuscrito com manuscript_write — um capítulo por chamada,
   fiel ao original, com resumo, ponto de vista (pov), local e quando. NÃO crie fichas do tipo chapter/scene.
   Veja a estrutura antes com manuscript_outline para não duplicar capítulos.
5. Confira os relatórios (criadas/atualizadas/não resolvidas/avisos). Use dry_run=true no lore_import se quiser pré-visualizar.

Tipos de ficha (type) e campos sugeridos em metadata
- character (Personagem): raca, idade, ocupacao, aparencia, personalidade, objetivo
- location (Local): tipo [cidade|vila|fortaleza|ruína|floresta|montanha|masmorra|outro], clima, populacao, geografia, pontos
- region (Reino/Região): capital, governo, populacao, clima, extensao
- faction (Facção): lider, sede, tamanho, objetivo, aliados, inimigos
- item: tipo, raridade [comum|incomum|raro|lendário|único], poderes, dono, origem
- magic_system (Sistema de Magia): fonte, custo, regras, limitacoes
- species (Espécie): aparencia, habitat, comportamento, vida
- creature (Criatura): habitat, dieta, tamanho, perigo [inofensivo|baixo|moderado|alto|letal], habilidades
- deity (Divindade): dominio, simbolo, alinhamento, seguidores
- religion (Religião): divindade, doutrina, rituais, hierarquia
- event (Evento): ano, local, participantes, causa, consequencias
- lore (Lenda/Saber): origem, veracidade [fato|lenda|boato|profecia], relevancia
- language (Idioma): falantes, escrita, origem
- (capítulos e cenas NÃO são fichas: vão para o Manuscrito via manuscript_write)
- note (Nota): sem campos
Os campos de metadata são texto livre; use as chaves acima (sem acento) para aparecerem no formulário do app.

Campos de cada ficha
- title (obrigatório, o nome canônico), type (obrigatório), summary (1–3 frases),
  body (Markdown simples: #/## títulos, listas com -, **negrito**, *itálico*; cada linha vira um parágrafo),
  status (draft|canon|archived), importance (0–5), tags [lista], attributes {chave: valor} para dados extras.
- aliases: apelidos, títulos e formas curtas do nome (ex.: "Al", "O Corvo", "a Rainha Vermelha").

Relações (relationships: source → target, por título)
- Tipos do menu do app: aliado_de, inimigo_de, pai_de, mae_de, casado_com, governa, pertence_a, aparece_em.
- Outros tipos em snake_case são aceitos (ex.: mentor_de, rival_de, irmao_de, filho_de) e aparecem como texto.
- "contem" vira hierarquia (igual a memberships).

Hierarquia (memberships: container contém member)
- Ex.: Reino contém Cidade; Facção contém Personagem (role: "líder"); Capítulo contém Cena.

Linha do tempo (timeline)
- year é um inteiro no calendário do mundo (negativo = antes da era). end_year opcional.
- entry = ficha principal (ex.: o card do evento); participants = outras fichas envolvidas.

Fichas já existentes (on_existing)
- fill (padrão): só preenche campos vazios; acrescenta tags, atributos, relações.
- append: igual a fill, mas acrescenta o body novo ao final do corpo existente.
- overwrite: substitui os campos enviados. skip: não mexe na ficha (só liga relações).

Boas práticas
- Um título por entidade (o nome mais completo); apelidos e alcunhas vão em aliases.
- Prefira status draft para material novo; marque canon só o que o autor confirmou.
- Não invente: importe só o que está na história; dúvidas viram nota (type note).
- A importação NÃO usa créditos de IA. Embeddings (busca semântica) são opcionais: embed=true ou ai_reembed_entries depois.
`;

// texto de uma entrada para embedding — mesma regra do app (backend/src/lib/embedding.ts).
function textFromDoc(node) {
  if (!node || typeof node !== "object") return "";
  if (typeof node.text === "string") return node.text;
  if (Array.isArray(node.content)) return node.content.map(textFromDoc).join(" ");
  return "";
}
function entryText(e) {
  return [e.title, e.summary ?? "", textFromDoc(e.body)].filter((s) => s && s.trim()).join("\n").trim();
}

  return { cleanAliases, slugify, resolveOwner, inlineToNodes, mdToDoc, docEmpty, appendDoc, addTag, upsertAttr, NEW_REL_TYPES_HINT, loreImport, countWords, INLINE_BLOCKS, docText, inlineMd, docToMarkdown, initManuscript, manuscriptWrite, LORE_GUIDE, textFromDoc, entryText };
}
