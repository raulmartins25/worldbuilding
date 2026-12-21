// Loregrid MCP — conector remoto (Streamable HTTP) para administrar o Loregrid pelo Claude.
// Endpoint: POST /mcp/<MCP_SECRET>   (o segredo no caminho é a autenticação)
// Ferramentas: banco (schema loregrid), dados do app, importação de histórias, saúde, containers/logs, deploy, código no GitHub e IA.

import express from "express";
import postgres from "postgres";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

// ── config ──────────────────────────────────────────────────────────────────
const env = process.env;
const PORT = Number(env.PORT ?? 3001);
const MCP_SECRET = env.MCP_SECRET ?? "";
const API_URL = env.API_INTERNAL_URL ?? "http://api:3000";
const WEB_URL = env.WEB_INTERNAL_URL ?? "http://web:80";
const PUBLIC_APP_URL = env.PUBLIC_APP_URL ?? "";
const DOCKER_URL = env.DOCKER_PROXY_URL ?? "http://dockerproxy:2375";
const CONTAINER_PREFIX = env.CONTAINER_PREFIX ?? "n8n_loregrid-";
const DEPLOY_URL = env.EASYPANEL_DEPLOY_URL ?? "";
const GH_REPO = env.GITHUB_REPO ?? "raulmartins25/worldbuilding";
const GH_BRANCH = env.GITHUB_BRANCH ?? "main";
const GH_TOKEN = env.GITHUB_TOKEN ?? "";
const AI_KEY = env.OPENROUTER_API_KEY || env.OPEN_ROUTER_KEY || "";
const AI_BASE = env.OPENAI_BASE_URL ?? "https://openrouter.ai/api/v1";
const AI_MODELS = {
  chat: env.OPENAI_CHAT_MODEL ?? "openai/gpt-4o-mini",
  extract: env.OPENAI_EXTRACT_MODEL ?? "openai/gpt-4o",
  embed: env.OPENAI_EMBED_MODEL ?? "openai/text-embedding-3-small",
  image: env.OPENAI_IMAGE_MODEL ?? "google/gemini-2.5-flash-image",
};

if (MCP_SECRET.length < 24) {
  console.error("MCP_SECRET ausente ou curto demais (mínimo 24 caracteres). Encerrando.");
  process.exit(1);
}

// ── banco ───────────────────────────────────────────────────────────────────
// conecta como o usuário loregrid (search_path = loregrid, extensions): só enxerga o schema do app.
const sql = postgres(env.DATABASE_URL ?? "", {
  max: 5,
  idle_timeout: 30,
  connect_timeout: 10,
  onnotice: () => {},
  connection: { application_name: "loregrid-mcp" },
});

const MAX_ROWS = 200;
const MAX_CELL = 2000;

function clean(v) {
  if (v === null || v === undefined) return v;
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return `<${v.length} bytes>`;
  if (typeof v === "string") return v.length > MAX_CELL ? v.slice(0, MAX_CELL) + `… (+${v.length - MAX_CELL} chars)` : v;
  if (Array.isArray(v)) return v.length > 50 && typeof v[0] === "number" ? `<vetor de ${v.length} números>` : v.map(clean);
  if (typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]));
  return v;
}

function cleanRows(rows) {
  const out = rows.slice(0, MAX_ROWS).map((r) => clean({ ...r }));
  return { rows: out, returned: out.length, total: rows.length, truncated: rows.length > MAX_ROWS };
}

// ── helpers de resposta ─────────────────────────────────────────────────────
const ok = (data) => ({ content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] });
const fail = (msg) => ({ content: [{ type: "text", text: `Erro: ${msg}` }], isError: true });
const safe = (fn) => async (args) => {
  try {
    return await fn(args ?? {});
  } catch (e) {
    return fail(e?.message ?? String(e));
  }
};

async function fetchText(url, opts = {}, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    return { status: res.status, ok: res.ok, headers: res.headers, text: await res.text() };
  } finally {
    clearTimeout(t);
  }
}

// ── docker (via docker-socket-proxy somente leitura) ────────────────────────
async function dockerJson(path) {
  const r = await fetchText(`${DOCKER_URL}${path}`);
  if (!r.ok) throw new Error(`docker ${path} → ${r.status} ${r.text.slice(0, 200)}`);
  return JSON.parse(r.text);
}

async function loregridContainers() {
  const list = await dockerJson(`/containers/json?all=1`);
  return list
    .map((c) => ({ id: c.Id, name: (c.Names?.[0] ?? "").replace(/^\//, ""), state: c.State, status: c.Status, image: c.Image, created: new Date(c.Created * 1000).toISOString() }))
    .filter((c) => c.name.startsWith(CONTAINER_PREFIX));
}

// logs do docker sem TTY vêm multiplexados: cabeçalho de 8 bytes por bloco.
function demuxDockerLogs(buf) {
  const out = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const stream = buf[i];
    const size = buf.readUInt32BE(i + 4);
    if (stream > 2 || i + 8 + size > buf.length) return buf.toString("utf8"); // não é multiplexado
    out.push(buf.subarray(i + 8, i + 8 + size).toString("utf8"));
    i += 8 + size;
  }
  return out.join("");
}

async function containerLogs(service, tail, sinceMinutes) {
  const all = await loregridContainers();
  const c = all.find((x) => x.name.startsWith(`${CONTAINER_PREFIX}${service}`));
  if (!c) throw new Error(`container do serviço "${service}" não encontrado (existentes: ${all.map((x) => x.name).join(", ") || "nenhum"})`);
  const since = sinceMinutes ? Math.floor(Date.now() / 1000) - sinceMinutes * 60 : 0;
  const res = await fetch(`${DOCKER_URL}/containers/${c.id}/logs?stdout=1&stderr=1&timestamps=1&tail=${tail}&since=${since}`);
  if (!res.ok) throw new Error(`docker logs → ${res.status}`);
  const text = demuxDockerLogs(Buffer.from(await res.arrayBuffer()));
  return { container: c.name, state: c.state, status: c.status, text };
}

// ── GitHub ──────────────────────────────────────────────────────────────────
function ghHeaders() {
  const h = { Accept: "application/vnd.github+json", "User-Agent": "loregrid-mcp", "X-GitHub-Api-Version": "2022-11-28" };
  if (GH_TOKEN) h.Authorization = `Bearer ${GH_TOKEN}`;
  return h;
}
async function gh(path, opts = {}) {
  const r = await fetchText(`https://api.github.com${path}`, { ...opts, headers: { ...ghHeaders(), ...(opts.headers ?? {}) } }, 20000);
  if (!r.ok) throw new Error(`GitHub ${r.status}: ${r.text.slice(0, 300)}`);
  return r.text ? JSON.parse(r.text) : {};
}
const encPath = (p) => p.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");

// ── IA (OpenRouter) ─────────────────────────────────────────────────────────
async function ai(path, body) {
  if (!AI_KEY) throw new Error("OPENROUTER_API_KEY não configurada no serviço mcp");
  const r = await fetchText(`${AI_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${AI_KEY}`, "X-Title": "Loregrid MCP" },
    body: JSON.stringify(body),
  }, 60000);
  if (!r.ok) throw new Error(`OpenRouter ${r.status}: ${r.text.slice(0, 300)}`);
  return JSON.parse(r.text);
}

// ── ferramentas ─────────────────────────────────────────────────────────────
const RO = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

function buildServer() {
  const server = new McpServer({ name: "loregrid", version: "1.1.0" });
  const tool = (name, title, description, inputSchema, annotations, handler) =>
    server.registerTool(name, { title, description, inputSchema, annotations: { title, ...annotations } }, safe(handler));

  // ── visão geral / saúde ──
  tool("loregrid_overview", "Visão geral do Loregrid",
    "Resumo do sistema: saúde da API e do site, conexão com o banco, contagens principais, containers e configuração de IA. Bom ponto de partida.",
    {}, RO, async () => {
      const [api, web, db, containers] = await Promise.allSettled([
        fetchText(`${API_URL}/health`, {}, 5000),
        fetchText(`${WEB_URL}/`, {}, 5000),
        sql`SELECT
              (SELECT count(*) FROM users)    AS users,
              (SELECT count(*) FROM projects) AS projects,
              (SELECT count(*) FROM entries)  AS entries,
              (SELECT count(*) FROM entries WHERE embedding IS NULL) AS entries_sem_embedding,
              (SELECT count(*) FROM relationships) AS relationships,
              (SELECT count(*) FROM ai_checks WHERE status = 'open') AS ai_checks_abertos,
              (SELECT max(name) FROM _migrations) AS ultima_migration,
              pg_size_pretty(sum(pg_total_relation_size(c.oid))) AS tamanho_schema
            FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'loregrid' AND c.relkind = 'r'`,
        loregridContainers(),
      ]);
      const val = (p, f) => (p.status === "fulfilled" ? f(p.value) : { erro: String(p.reason?.message ?? p.reason) });
      return ok({
        url_publica: PUBLIC_APP_URL || null,
        api: val(api, (r) => ({ status: r.status, body: r.text.slice(0, 200) })),
        site: val(web, (r) => ({ status: r.status })),
        banco: val(db, (r) => clean({ ...r[0] })),
        containers: val(containers, (r) => r.map(({ id, ...c }) => c)),
        ia: { configurada: !!AI_KEY, base: AI_BASE, modelos: AI_MODELS },
        deploy_configurado: !!DEPLOY_URL,
        github: { repo: GH_REPO, branch: GH_BRANCH, escrita_habilitada: !!GH_TOKEN },
      });
    });

  tool("app_health", "Checar saúde do app",
    "Faz requisições à API (/health e /api/v1/auth/me), ao site interno e, se configurada, à URL pública.",
    {}, RO, async () => {
      const checks = { api_health: `${API_URL}/health`, api_auth: `${API_URL}/api/v1/auth/me`, site_interno: `${WEB_URL}/`, proxy_site_api: `${WEB_URL}/api/v1/auth/me` };
      if (PUBLIC_APP_URL) checks.site_publico = PUBLIC_APP_URL;
      const out = {};
      for (const [k, url] of Object.entries(checks)) {
        const t0 = Date.now();
        try {
          const r = await fetchText(url, {}, 8000);
          out[k] = { status: r.status, ms: Date.now() - t0, amostra: r.text.slice(0, 120) };
        } catch (e) {
          out[k] = { erro: String(e?.message ?? e), ms: Date.now() - t0 };
        }
      }
      out.nota = "api_auth e proxy_site_api devem responder 401 sem login — isso significa que estão no ar.";
      return ok(out);
    });

  // ── banco ──
  tool("db_list_tables", "Listar tabelas",
    "Lista as tabelas do schema loregrid com número aproximado de linhas e tamanho.",
    {}, RO, async () => {
      const rows = await sql`
        SELECT c.relname AS tabela, c.reltuples::bigint AS linhas_aprox,
               pg_size_pretty(pg_total_relation_size(c.oid)) AS tamanho,
               obj_description(c.oid) AS comentario
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'loregrid' AND c.relkind IN ('r','p')
        ORDER BY c.relname`;
      return ok(rows.map((r) => clean({ ...r })));
    });

  tool("db_describe_table", "Descrever tabela",
    "Mostra colunas (tipo, nulo, padrão), índices, chaves estrangeiras e gatilhos de uma tabela do schema loregrid.",
    { table: z.string().describe("nome da tabela, ex.: entries") }, RO, async ({ table }) => {
      const cols = await sql`
        SELECT a.attname AS coluna, format_type(a.atttypid, a.atttypmod) AS tipo, NOT a.attnotnull AS aceita_nulo,
               pg_get_expr(d.adbin, d.adrelid) AS padrao, a.attgenerated <> '' AS gerada
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = 'loregrid' AND c.relname = ${table} AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`;
      if (!cols.length) throw new Error(`tabela loregrid.${table} não existe`);
      const idx = await sql`SELECT indexname AS nome, indexdef AS definicao FROM pg_indexes WHERE schemaname = 'loregrid' AND tablename = ${table}`;
      const cons = await sql`
        SELECT con.conname AS nome, con.contype AS tipo, pg_get_constraintdef(con.oid) AS definicao
        FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'loregrid' AND c.relname = ${table}`;
      const trg = await sql`
        SELECT t.tgname AS nome, pg_get_triggerdef(t.oid) AS definicao
        FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'loregrid' AND c.relname = ${table} AND NOT t.tgisinternal`;
      return ok({ tabela: `loregrid.${table}`, colunas: cols.map((r) => ({ ...r })), indices: [...idx], restricoes: [...cons], gatilhos: [...trg] });
    });

  tool("db_query", "Consultar banco (somente leitura)",
    `Executa SQL de leitura no schema loregrid, numa transação READ ONLY com limite de 20s. Devolve até ${MAX_ROWS} linhas. Aceita parâmetros $1, $2… em "params".`,
    { sql: z.string().describe("consulta SQL (SELECT/WITH/EXPLAIN)"), params: z.array(z.any()).optional().describe("valores para $1, $2…") },
    RO, async ({ sql: q, params }) => {
      const t0 = Date.now();
      const rows = await sql.begin("read only", async (tx) => {
        await tx`SET LOCAL statement_timeout = 20000`;
        return tx.unsafe(q, params ?? []);
      });
      return ok({ ms: Date.now() - t0, ...cleanRows([...rows]) });
    });

  tool("db_execute", "Alterar banco (escrita)",
    "Executa SQL de escrita (INSERT/UPDATE/DELETE/DDL) no schema loregrid, numa única transação com limite de 60s. Se der erro, nada é gravado. Use dry_run=true para testar e desfazer.",
    {
      sql: z.string().describe("comando(s) SQL; vários comandos separados por ; são aceitos sem params"),
      params: z.array(z.any()).optional().describe("valores para $1, $2… (apenas com um único comando)"),
      dry_run: z.boolean().optional().describe("executa e desfaz no fim (padrão false)"),
    },
    WRITE, async ({ sql: q, params, dry_run }) => {
      const t0 = Date.now();
      let result;
      try {
        await sql.begin(async (tx) => {
          await tx`SET LOCAL statement_timeout = 60000`;
          const r = params?.length ? await tx.unsafe(q, params) : await tx.unsafe(q);
          const parts = Array.isArray(r) && Array.isArray(r[0]) ? r : [r];
          result = parts.map((p) => ({ comando: p.command, linhas_afetadas: p.count, ...(p.length ? cleanRows([...p]) : {}) }));
          if (dry_run) throw Object.assign(new Error("__dry_run__"), { dry: true });
        });
      } catch (e) {
        if (!e?.dry) throw e;
      }
      return ok({ ms: Date.now() - t0, gravado: !dry_run, resultado: result });
    });

  tool("db_migrations", "Migrations aplicadas",
    "Lista as migrations registradas em loregrid._migrations e os arquivos de migration no repositório.",
    {}, RO, async () => {
      const applied = await sql`SELECT name, applied_at FROM _migrations ORDER BY name`;
      let repo = null;
      try {
        repo = (await gh(`/repos/${GH_REPO}/contents/backend/db/migrations?ref=${GH_BRANCH}`)).map((f) => f.name);
      } catch (e) {
        repo = `erro ao ler repo: ${e.message}`;
      }
      return ok({ aplicadas: applied.map((r) => clean({ ...r })), no_repositorio: repo });
    });

  // ── dados do app ──
  tool("app_stats", "Estatísticas do app",
    "Números do Loregrid: usuários, projetos, entradas por tipo e status, relações, eventos de timeline, mapas e checagens de IA.",
    {}, RO, async () => {
      const [geral] = await sql`SELECT
          (SELECT count(*) FROM users) AS usuarios,
          (SELECT count(*) FROM users WHERE created_at > now() - interval '7 days') AS usuarios_7d,
          (SELECT count(*) FROM projects) AS projetos,
          (SELECT count(*) FROM entries) AS entradas,
          (SELECT count(*) FROM relationships) AS relacoes,
          (SELECT count(*) FROM memberships) AS pertencimentos,
          (SELECT count(*) FROM timeline_events) AS eventos_timeline,
          (SELECT count(*) FROM maps) AS mapas,
          (SELECT count(*) FROM map_pins) AS pins,
          (SELECT count(*) FROM boards) AS boards,
          (SELECT count(*) FROM tags) AS tags`;
      const porTipo = await sql`SELECT type AS tipo, count(*) AS n FROM entries GROUP BY 1 ORDER BY 2 DESC`;
      const porStatus = await sql`SELECT status, count(*) AS n FROM entries GROUP BY 1 ORDER BY 2 DESC`;
      const ia = await sql`SELECT kind AS tipo, status, count(*) AS n FROM ai_checks GROUP BY 1,2 ORDER BY 1,2`;
      return ok(clean({ geral: { ...geral }, entradas_por_tipo: [...porTipo], entradas_por_status: [...porStatus], checagens_ia: [...ia] }));
    });

  tool("app_list_users", "Listar usuários",
    "Lista usuários do Loregrid (sem senhas), com número de projetos e entradas. Filtro opcional por e-mail ou nome.",
    { search: z.string().optional(), limit: z.number().int().min(1).max(200).optional() }, RO, async ({ search, limit }) => {
      const s = search ? `%${search}%` : null;
      const rows = await sql`
        SELECT u.id, u.email, u.display_name, u.provider, u.created_at,
               (SELECT count(*) FROM projects p WHERE p.user_id = u.id) AS projetos,
               (SELECT count(*) FROM entries e WHERE e.user_id = u.id) AS entradas
        FROM users u
        WHERE ${s}::text IS NULL OR u.email::text ILIKE ${s} OR u.display_name ILIKE ${s}
        ORDER BY u.created_at DESC LIMIT ${limit ?? 50}`;
      return ok(cleanRows([...rows]));
    });

  tool("app_list_projects", "Listar projetos (mundos)",
    "Lista os projetos/mundos com dono e contagens. Filtro opcional por e-mail do dono ou nome.",
    { owner_email: z.string().optional(), search: z.string().optional(), limit: z.number().int().min(1).max(200).optional() },
    RO, async ({ owner_email, search, limit }) => {
      const s = search ? `%${search}%` : null;
      const rows = await sql`
        SELECT p.id, p.name, p.slug, u.email AS dono, p.created_at, p.updated_at,
               (SELECT count(*) FROM entries e WHERE e.project_id = p.id) AS entradas,
               (SELECT count(*) FROM relationships r WHERE r.project_id = p.id) AS relacoes,
               (SELECT count(*) FROM timeline_events t WHERE t.project_id = p.id) AS eventos,
               (SELECT count(*) FROM maps m WHERE m.project_id = p.id) AS mapas
        FROM projects p JOIN users u ON u.id = p.user_id
        WHERE (${owner_email ?? null}::text IS NULL OR u.email = ${owner_email ?? null})
          AND (${s}::text IS NULL OR p.name ILIKE ${s} OR p.slug ILIKE ${s})
        ORDER BY p.updated_at DESC LIMIT ${limit ?? 50}`;
      return ok(cleanRows([...rows]));
    });

  tool("app_search_entries", "Buscar entradas (cards)",
    "Busca entradas (personagens, locais, facções…) por texto no título/resumo. Filtros opcionais por projeto, tipo e status.",
    {
      query: z.string().optional().describe("texto a procurar"),
      project_id: z.string().uuid().optional(),
      type: z.string().optional().describe("character, location, region, faction, item, magic_system, species, creature, deity, religion, event, lore, language, scene, chapter, note"),
      status: z.enum(["draft", "canon", "archived"]).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }, RO, async ({ query, project_id, type, status, limit }) => {
      const q = query ? `%${query}%` : null;
      const rows = await sql`
        SELECT e.id, e.title, e.type, e.status, e.importance, left(e.summary, 300) AS summary,
               p.name AS projeto, e.project_id, e.updated_at, e.embedding IS NOT NULL AS tem_embedding
        FROM entries e JOIN projects p ON p.id = e.project_id
        WHERE (${q}::text IS NULL OR e.title ILIKE ${q} OR e.summary ILIKE ${q})
          AND (${project_id ?? null}::uuid IS NULL OR e.project_id = ${project_id ?? null})
          AND (${type ?? null}::text IS NULL OR e.type::text = ${type ?? null})
          AND (${status ?? null}::text IS NULL OR e.status::text = ${status ?? null})
        ORDER BY e.importance DESC, e.updated_at DESC LIMIT ${limit ?? 50}`;
      return ok(cleanRows([...rows]));
    });

  tool("app_get_entry", "Ver entrada completa",
    "Mostra uma entrada com corpo, metadados, atributos, tags, relações, pertencimentos, referências e eventos de timeline.",
    { id: z.string().uuid() }, RO, async ({ id }) => {
      const [e] = await sql`SELECT e.*, p.name AS projeto FROM entries e JOIN projects p ON p.id = e.project_id WHERE e.id = ${id}`;
      if (!e) throw new Error("entrada não encontrada");
      delete e.embedding;
      delete e.search;
      const [attrs, tags, rels, members, refs, events] = await Promise.all([
        sql`SELECT key, value, value_num, unit FROM attributes WHERE entry_id = ${id} ORDER BY key`,
        sql`SELECT t.name, t.color FROM entry_tags et JOIN tags t ON t.id = et.tag_id WHERE et.entry_id = ${id}`,
        sql`SELECT r.id, r.type, r.label,
                   CASE WHEN r.source_id = ${id} THEN 'saida' ELSE 'entrada' END AS direcao,
                   o.id AS outro_id, o.title AS outro_titulo, o.type AS outro_tipo
            FROM relationships r JOIN entries o ON o.id = CASE WHEN r.source_id = ${id} THEN r.target_id ELSE r.source_id END
            WHERE r.source_id = ${id} OR r.target_id = ${id}`,
        sql`SELECT m.role, CASE WHEN m.container_id = ${id} THEN 'contem' ELSE 'pertence_a' END AS relacao,
                   o.id AS outro_id, o.title AS outro_titulo, o.type AS outro_tipo
            FROM memberships m JOIN entries o ON o.id = CASE WHEN m.container_id = ${id} THEN m.member_id ELSE m.container_id END
            WHERE m.container_id = ${id} OR m.member_id = ${id}`,
        sql`SELECT kind, url, title, left(content, 500) AS content FROM references_ WHERE entry_id = ${id}`,
        sql`SELECT t.id, t.title, t.start_value, t.end_value, te.role
            FROM timeline_event_entries te JOIN timeline_events t ON t.id = te.event_id WHERE te.entry_id = ${id}
            UNION SELECT id, title, start_value, end_value, 'principal' FROM timeline_events WHERE entry_id = ${id}`,
      ]);
      return ok(clean({ entrada: { ...e }, atributos: [...attrs], tags: [...tags], relacoes: [...rels], pertencimentos: [...members], referencias: [...refs], eventos: [...events] }));
    });

  // ── containers / logs / deploy ──
  tool("containers_status", "Status dos containers",
    "Lista os containers do Loregrid (api, web, mcp…) com estado, status e imagem.",
    {}, RO, async () => ok((await loregridContainers()).map(({ id, ...c }) => ({ ...c, id: id.slice(0, 12) }))));

  tool("container_logs", "Ver logs",
    "Mostra os últimos logs de um serviço do Loregrid. Filtro opcional por texto (sem diferenciar maiúsculas).",
    {
      service: z.enum(["api", "web", "mcp", "dockerproxy"]).describe("serviço do compose"),
      tail: z.number().int().min(1).max(2000).optional().describe("quantas linhas (padrão 200)"),
      since_minutes: z.number().int().min(1).max(10080).optional().describe("só os últimos N minutos"),
      grep: z.string().optional().describe("só linhas que contenham este texto"),
    }, RO, async ({ service, tail, since_minutes, grep }) => {
      const r = await containerLogs(service, tail ?? 200, since_minutes);
      let lines = r.text.split("\n").filter(Boolean);
      if (grep) lines = lines.filter((l) => l.toLowerCase().includes(grep.toLowerCase()));
      const text = lines.join("\n");
      return ok(`# ${r.container} — ${r.state} (${r.status}) — ${lines.length} linhas\n${text.length > 60000 ? "…" + text.slice(-60000) : text}`);
    });

  tool("deploy_redeploy", "Reimplantar (deploy)",
    "Dispara um novo deploy do serviço loregrid no Easypanel (rebuild a partir do GitHub + restart de api, web e do próprio mcp). Leva ~1–3 min; esta conexão pode cair durante o restart.",
    {}, { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, async () => {
      if (!DEPLOY_URL) throw new Error("EASYPANEL_DEPLOY_URL não configurada no ambiente do serviço");
      // o IP público do painel (porta 3000) não é alcançável de dentro dos containers; tenta também pela rede interna.
      const path = new URL(DEPLOY_URL).pathname;
      const candidates = [...new Set([`${env.EASYPANEL_INTERNAL_URL ?? "http://easypanel:3000"}${path}`, DEPLOY_URL, ...(env.EASYPANEL_PUBLIC_URL ? [`${env.EASYPANEL_PUBLIC_URL.replace(/\/+$/, "")}${path}`] : [])])];
      let r, lastErr;
      for (const url of candidates) {
        try {
          r = await fetchText(url, { method: "POST" }, 8000);
          if (r.status === 404 || r.status === 405) r = await fetchText(url, { method: "GET" }, 8000);
          if (r.ok) break;
          lastErr = `${r.status} ${r.text.slice(0, 120)}`;
        } catch (e) {
          lastErr = e?.cause?.code ?? e?.name ?? String(e);
          r = undefined;
        }
      }
      if (!r?.ok) throw new Error(`não consegui disparar o deploy (${lastErr})`);
      return ok({ disparado: true, status: r.status, resposta: r.text.slice(0, 200), dica: "Acompanhe com containers_status e container_logs em 1–3 minutos." });
    });

  // ── código (GitHub) ──
  tool("repo_recent_commits", "Commits recentes",
    "Lista os últimos commits do repositório do Loregrid.",
    { limit: z.number().int().min(1).max(50).optional(), path: z.string().optional().describe("só commits que mexem neste caminho") },
    RO, async ({ limit, path }) => {
      const qs = new URLSearchParams({ sha: GH_BRANCH, per_page: String(limit ?? 10) });
      if (path) qs.set("path", path);
      const list = await gh(`/repos/${GH_REPO}/commits?${qs}`);
      return ok(list.map((c) => ({ sha: c.sha.slice(0, 7), data: c.commit.author?.date, autor: c.commit.author?.name, mensagem: c.commit.message.split("\n")[0] })));
    });

  tool("repo_list_files", "Listar arquivos do código",
    "Lista arquivos e pastas de um caminho do repositório (ou a árvore inteira com recursive=true).",
    { path: z.string().optional().describe("ex.: backend/src/routes"), recursive: z.boolean().optional() },
    RO, async ({ path, recursive }) => {
      if (recursive) {
        const t = await gh(`/repos/${GH_REPO}/git/trees/${GH_BRANCH}?recursive=1`);
        const pre = path ? path.replace(/\/+$/, "") + "/" : "";
        return ok(t.tree.filter((x) => x.type === "blob" && x.path.startsWith(pre)).map((x) => `${x.path} (${x.size} B)`).join("\n"));
      }
      const list = await gh(`/repos/${GH_REPO}/contents/${encPath(path ?? "")}?ref=${GH_BRANCH}`);
      return ok((Array.isArray(list) ? list : [list]).map((f) => `${f.type === "dir" ? "📁" : "📄"} ${f.path}${f.type === "file" ? ` (${f.size} B)` : ""}`).join("\n"));
    });

  tool("repo_read_file", "Ler arquivo do código",
    "Lê um arquivo do repositório (branch main por padrão). Para arquivos grandes, use start_line/end_line.",
    { path: z.string(), ref: z.string().optional(), start_line: z.number().int().min(1).optional(), end_line: z.number().int().min(1).optional() },
    RO, async ({ path, ref, start_line, end_line }) => {
      const r = await fetchText(`https://raw.githubusercontent.com/${GH_REPO}/${encodeURIComponent(ref ?? GH_BRANCH)}/${encPath(path)}`,
        GH_TOKEN ? { headers: { Authorization: `Bearer ${GH_TOKEN}` } } : {}, 20000);
      if (!r.ok) throw new Error(`não consegui ler ${path} (${r.status})`);
      const lines = r.text.split("\n");
      const a = (start_line ?? 1) - 1;
      const b = end_line ?? Math.min(lines.length, a + 800);
      const body = lines.slice(a, b).map((l, i) => `${String(a + i + 1).padStart(5)}  ${l}`).join("\n");
      return ok(`# ${path} — linhas ${a + 1}-${Math.min(b, lines.length)} de ${lines.length}\n${body}`);
    });

  tool("repo_write_file", "Gravar arquivo no código",
    "Cria ou substitui um arquivo no repositório com um commit direto na branch (precisa de GITHUB_TOKEN). Depois, use deploy_redeploy para publicar.",
    { path: z.string(), content: z.string().describe("conteúdo completo do arquivo"), message: z.string().describe("mensagem do commit") },
    WRITE, async ({ path, content, message }) => {
      if (!GH_TOKEN) throw new Error("escrita no GitHub desabilitada: configure GITHUB_TOKEN no ambiente do serviço");
      let sha;
      try {
        sha = (await gh(`/repos/${GH_REPO}/contents/${encPath(path)}?ref=${GH_BRANCH}`)).sha;
      } catch { /* arquivo novo */ }
      const r = await gh(`/repos/${GH_REPO}/contents/${encPath(path)}`, {
        method: "PUT",
        body: JSON.stringify({ message, content: Buffer.from(content, "utf8").toString("base64"), branch: GH_BRANCH, ...(sha ? { sha } : {}) }),
      });
      return ok({ commit: r.commit?.sha?.slice(0, 7), url: r.commit?.html_url, arquivo: path, novo: !sha });
    });

  tool("repo_delete_file", "Apagar arquivo do código",
    "Apaga um arquivo do repositório com um commit direto na branch (precisa de GITHUB_TOKEN). O histórico do Git mantém a versão anterior.",
    { path: z.string(), message: z.string() }, WRITE, async ({ path, message }) => {
      if (!GH_TOKEN) throw new Error("escrita no GitHub desabilitada: configure GITHUB_TOKEN no ambiente do serviço");
      const { sha } = await gh(`/repos/${GH_REPO}/contents/${encPath(path)}?ref=${GH_BRANCH}`);
      const r = await gh(`/repos/${GH_REPO}/contents/${encPath(path)}`, { method: "DELETE", body: JSON.stringify({ message, sha, branch: GH_BRANCH }) });
      return ok({ commit: r.commit?.sha?.slice(0, 7), url: r.commit?.html_url, apagado: path });
    });

  // ── IA ──
  tool("ai_status", "Status da IA",
    "Mostra a configuração de IA (OpenRouter) e, com test=true, faz uma chamada mínima de chat e de embedding para confirmar que a chave funciona.",
    { test: z.boolean().optional() }, RO, async ({ test }) => {
      const out = { configurada: !!AI_KEY, base: AI_BASE, modelos: AI_MODELS };
      if (test && AI_KEY) {
        const c = await ai("/chat/completions", { model: AI_MODELS.chat, messages: [{ role: "user", content: "Responda só: ok" }], max_tokens: 5 });
        const e = await ai("/embeddings", { model: AI_MODELS.embed, input: "teste" });
        out.teste = { chat: c.choices?.[0]?.message?.content, embedding_dims: e.data?.[0]?.embedding?.length, esperado_dims: 1536 };
      }
      return ok(out);
    });

  tool("ai_reembed_entries", "Recalcular embeddings",
    "Gera embeddings (busca semântica) para entradas que estão sem — ou para todas de um projeto com all=true. Usa o mesmo texto do app (título + resumo + corpo).",
    { project_id: z.string().uuid().optional(), all: z.boolean().optional(), limit: z.number().int().min(1).max(500).optional() },
    WRITE, async ({ project_id, all, limit }) => {
      const rows = await sql`
        SELECT id, title, summary, body FROM entries
        WHERE (${project_id ?? null}::uuid IS NULL OR project_id = ${project_id ?? null})
          AND (${!!all} OR embedding IS NULL)
        ORDER BY updated_at DESC LIMIT ${limit ?? 100}`;
      let feitos = 0;
      const erros = [];
      for (const r of rows) {
        try {
          const text = entryText(r);
          if (!text) continue;
          const e = await ai("/embeddings", { model: AI_MODELS.embed, input: text.slice(0, 8000) });
          const vec = e.data?.[0]?.embedding;
          if (!vec || vec.length !== 1536) throw new Error(`embedding com ${vec?.length} dimensões (esperado 1536)`);
          await sql`UPDATE entries SET embedding = ${"[" + vec.join(",") + "]"}::vector WHERE id = ${r.id}`;
          feitos++;
        } catch (err) {
          erros.push({ id: r.id, titulo: r.title, erro: String(err?.message ?? err).slice(0, 200) });
        }
      }
      return ok({ candidatos: rows.length, atualizados: feitos, erros });
    });

  // ══ importação de histórias (Claude extrai; o servidor só grava — sem gastar IA) ══
  tool("lore_guide", "Guia de importação de histórias",
    "LEIA ANTES DE IMPORTAR. Explica como transformar uma história/conversa em fichas do Loregrid: tipos de ficha, campos de cada tipo, tipos de relação, hierarquia (contém), linha do tempo e como evitar duplicatas.",
    {}, RO, async () => ok(LORE_GUIDE));

  tool("lore_create_project", "Criar mundo (projeto)",
    "Cria um novo mundo/projeto no Loregrid para um usuário (padrão: o único usuário, se houver só um). Devolve o project_id.",
    {
      name: z.string().min(1),
      description: z.string().optional(),
      owner_email: z.string().optional().describe("e-mail do dono; opcional se só existir um usuário"),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async ({ name, description, owner_email }) => {
      const owner = await resolveOwner(owner_email);
      let slug = slugify(name);
      const [clash] = await sql`SELECT 1 FROM projects WHERE user_id = ${owner.id} AND slug = ${slug}`;
      if (clash) slug = `${slug}-${Math.random().toString(16).slice(2, 6)}`;
      const [p] = await sql`INSERT INTO projects (user_id, name, slug, description) VALUES (${owner.id}, ${name}, ${slug}, ${description ?? null}) RETURNING id, name, slug`;
      await sql`INSERT INTO boards (project_id, name) VALUES (${p.id}, 'Main')`;
      return ok({ project_id: p.id, name: p.name, slug: p.slug, dono: owner.email });
    });

  tool("lore_world_index", "Índice do mundo",
    "Lista TODAS as fichas de um mundo (id, tipo, título, resumo curto), a hierarquia e os eventos da linha do tempo. Use antes de importar para reaproveitar fichas existentes e não duplicar.",
    { project_id: z.string().uuid() }, RO, async ({ project_id }) => {
      const [p] = await sql`SELECT p.id, p.name, u.email AS dono FROM projects p JOIN users u ON u.id = p.user_id WHERE p.id = ${project_id}`;
      if (!p) throw new Error("projeto não encontrado");
      const ents = await sql`SELECT id, type, title, aliases AS apelidos, status, left(coalesce(summary, ''), 160) AS resumo FROM entries WHERE project_id = ${project_id} ORDER BY type, title`;
      const tree = await sql`SELECT c.title AS contem, m.title AS membro, ms.role FROM memberships ms JOIN entries c ON c.id = ms.container_id JOIN entries m ON m.id = ms.member_id WHERE ms.project_id = ${project_id}`;
      const rels = await sql`SELECT count(*)::int AS n FROM relationships WHERE project_id = ${project_id}`;
      const evs = await sql`SELECT title, start_value AS ano, end_value AS ano_fim FROM timeline_events WHERE project_id = ${project_id} ORDER BY start_value`;
      const tags = await sql`SELECT name FROM tags WHERE project_id = ${project_id} ORDER BY name`;
      return ok({ mundo: { ...p }, total_fichas: ents.length, fichas: ents.map((r) => ({ ...r })), hierarquia: tree.map((r) => ({ ...r })), relacoes: rels[0].n, linha_do_tempo: evs.map((r) => clean({ ...r })), tags: tags.map((t) => t.name) });
    });

  tool("lore_import", "Importar história para o mundo",
    "Grava de uma vez fichas, relações, hierarquia (contém), tags, atributos e eventos da linha do tempo num mundo. Referências entre itens são feitas pelo TÍTULO da ficha (sem diferenciar maiúsculas). Fichas com título já existente são reaproveitadas conforme on_existing. Tudo numa transação: se algo falhar, nada é gravado. Use dry_run=true para pré-visualizar. Leia lore_guide antes.",
    {
      project_id: z.string().uuid(),
      entries: z.array(z.object({
        title: z.string().min(1),
        type: z.enum(ENTRY_TYPES),
        summary: z.string().optional().describe("1–3 frases"),
        body: z.string().optional().describe("texto longo em Markdown simples (#, ##, -, **negrito**, *itálico*); para capítulo/cena, o texto da história"),
        status: z.enum(["draft", "canon", "archived"]).optional(),
        importance: z.number().int().min(0).max(5).optional(),
        metadata: z.record(z.any()).optional().describe("campos do tipo (veja lore_guide), ex.: {raca, idade, ocupacao}"),
        aliases: z.array(z.string()).optional().describe("apelidos/outros nomes (o Manuscrito reconhece esses nomes no texto)"),
        tags: z.array(z.string()).optional(),
        attributes: z.record(z.union([z.string(), z.number()])).optional().describe("atributos livres chave→valor, ex.: {altura: '1,80 m'}"),
      })).optional(),
      relationships: z.array(z.object({
        source: z.string(), target: z.string(),
        type: z.string().describe("aliado_de, inimigo_de, pai_de, mae_de, casado_com, governa, pertence_a, aparece_em, contem — ou outro em snake_case"),
        label: z.string().optional(),
      })).optional(),
      memberships: z.array(z.object({
        container: z.string().describe("título do que contém (ex.: reino, facção, capítulo)"),
        member: z.string().describe("título do que está contido"),
        role: z.string().optional(),
      })).optional(),
      timeline: z.array(z.object({
        title: z.string(),
        year: z.number().int().describe("ano no calendário do mundo (pode ser negativo)"),
        end_year: z.number().int().optional(),
        description: z.string().optional(),
        entry: z.string().optional().describe("ficha principal do evento (título)"),
        participants: z.array(z.string()).optional().describe("outras fichas envolvidas (títulos)"),
        importance: z.number().int().min(0).max(5).optional(),
        color: z.string().optional(),
      })).optional(),
      on_existing: z.enum(["fill", "append", "overwrite", "skip"]).optional()
        .describe("ficha com mesmo título: fill = só preenche o que estiver vazio (padrão); append = também acrescenta o body ao final; overwrite = substitui os campos enviados; skip = não mexe"),
      default_status: z.enum(["draft", "canon"]).optional().describe("status das fichas novas (padrão draft)"),
      embed: z.boolean().optional().describe("gera embeddings das fichas tocadas (usa créditos do OpenRouter; padrão false)"),
      dry_run: z.boolean().optional(),
    },
    WRITE, async (args) => {
      const r = await loreImport(args);
      return ok(r);
    });

  tool("lore_update_entry", "Atualizar ficha",
    "Altera uma ficha existente (por id, ou por título dentro de um mundo): título, tipo, resumo, corpo (substituir ou acrescentar), status, importância, metadados (mesclados), tags e atributos.",
    {
      id: z.string().uuid().optional(),
      project_id: z.string().uuid().optional(),
      title: z.string().optional().describe("título atual (se não passar id)"),
      new_title: z.string().optional(),
      type: z.enum(ENTRY_TYPES).optional(),
      summary: z.string().optional(),
      body: z.string().optional().describe("Markdown simples"),
      body_mode: z.enum(["replace", "append"]).optional().describe("padrão replace"),
      status: z.enum(["draft", "canon", "archived"]).optional(),
      importance: z.number().int().min(0).max(5).optional(),
      metadata: z.record(z.any()).optional().describe("chaves mescladas; valor null remove a chave"),
      add_aliases: z.array(z.string()).optional().describe("apelidos a acrescentar"),
      remove_aliases: z.array(z.string()).optional(),
      add_tags: z.array(z.string()).optional(),
      remove_tags: z.array(z.string()).optional(),
      attributes: z.record(z.union([z.string(), z.number(), z.null()])).optional().describe("null remove o atributo"),
    }, WRITE, async (a) => {
      const out = await sql.begin(async (tx) => {
        let e;
        if (a.id) [e] = await tx`SELECT * FROM entries WHERE id = ${a.id}`;
        else if (a.project_id && a.title) [e] = await tx`SELECT * FROM entries WHERE project_id = ${a.project_id} AND lower(trim(title)) = ${norm(a.title)} ORDER BY created_at LIMIT 1`;
        else throw new Error("informe id, ou project_id + title");
        if (!e) throw new Error("ficha não encontrada");
        const set = {};
        if (a.new_title) set.title = a.new_title;
        if (a.type) set.type = a.type;
        if (a.summary !== undefined) set.summary = a.summary;
        if (a.status) set.status = a.status;
        if (a.importance !== undefined) set.importance = a.importance;
        if (a.body !== undefined) set.body = a.body_mode === "append" ? appendDoc(e.body, mdToDoc(a.body)) : mdToDoc(a.body);
        if (a.add_aliases?.length || a.remove_aliases?.length) {
          const drop = new Set((a.remove_aliases ?? []).map(norm));
          set.aliases = cleanAliases([...(e.aliases ?? []), ...(a.add_aliases ?? [])].filter((x) => !drop.has(norm(x))), set.title ?? e.title);
        }
        if (a.metadata) {
          const md = { ...(e.metadata ?? {}) };
          for (const [k, v] of Object.entries(a.metadata)) if (v === null) delete md[k]; else md[k] = v;
          set.metadata = md;
        }
        if (Object.keys(set).length) {
          const ser = { ...set };
          if (ser.body) ser.body = tx.json(ser.body);
          if (ser.metadata) ser.metadata = tx.json(ser.metadata);
          await tx`UPDATE entries SET ${tx(ser, ...Object.keys(ser))} WHERE id = ${e.id}`;
        }
        for (const t of a.add_tags ?? []) await addTag(tx, e.project_id, e.id, t);
        for (const t of a.remove_tags ?? []) await tx`DELETE FROM entry_tags et USING tags t WHERE et.tag_id = t.id AND et.entry_id = ${e.id} AND lower(t.name) = ${norm(t)}`;
        for (const [k, v] of Object.entries(a.attributes ?? {})) {
          if (v === null) await tx`DELETE FROM attributes WHERE entry_id = ${e.id} AND key = ${k}`;
          else await upsertAttr(tx, e.project_id, e.id, k, v);
        }
        return { id: e.id, titulo: set.title ?? e.title, campos_alterados: Object.keys(set), tags_adicionadas: a.add_tags?.length ?? 0, atributos: Object.keys(a.attributes ?? {}).length };
      });
      return ok(out);
    });

  tool("lore_delete_entries", "Apagar fichas",
    "Apaga fichas pelo id (e, junto, suas relações, hierarquia, tags, atributos e cards no canvas). Útil para desfazer uma importação. Não dá para desfazer.",
    { ids: z.array(z.string().uuid()).min(1).max(500) },
    WRITE, async ({ ids }) => {
      const rows = await sql`DELETE FROM entries WHERE id IN ${sql(ids)} RETURNING id, title`;
      return ok({ apagadas: rows.length, fichas: rows.map((r) => r.title) });
    });

  // ══ Manuscrito (livros → partes → capítulos → cenas) ══
  tool("manuscript_outline", "Estrutura do manuscrito",
    "Mostra os livros e a árvore de partes, capítulos e cenas de um mundo (id, título, status, palavras, resumo). Use antes de gravar ou ler capítulos.",
    { project_id: z.string().uuid() }, RO, async ({ project_id }) => {
      await initManuscript(project_id);
      const books = await sql`SELECT id, title FROM books WHERE project_id = ${project_id} ORDER BY position, created_at`;
      const nodes = await sql`SELECT id, book_id, parent_id, kind, title, status, word_count, left(coalesce(summary, ''), 200) AS summary, position FROM manuscript_nodes WHERE project_id = ${project_id} ORDER BY position, created_at`;
      const tree = (bookId, parentId) => nodes.filter((n) => n.book_id === bookId && n.parent_id === parentId)
        .map((n) => ({ id: n.id, tipo: { part: "parte", chapter: "capítulo", scene: "cena" }[n.kind], titulo: n.title, status: n.status, palavras: n.word_count, ...(n.summary ? { resumo: n.summary } : {}), ...(nodes.some((c) => c.parent_id === n.id) ? { dentro: tree(bookId, n.id) } : {}) }));
      return ok(books.map((b) => ({ livro: b.title, id: b.id, conteudo: tree(b.id, null) })));
    });

  tool("manuscript_read", "Ler capítulo/cena",
    "Lê o texto de um capítulo, cena ou parte do manuscrito (em Markdown), com resumo, status, ponto de vista, local, data no mundo e notas.",
    { node_id: z.string().uuid(), include_children: z.boolean().optional().describe("capítulo: incluir também o texto das cenas dentro dele") },
    RO, async ({ node_id, include_children }) => {
      const [n] = await sql`
        SELECT n.*, pov.title AS pov, loc.title AS local, b.title AS livro
        FROM manuscript_nodes n JOIN books b ON b.id = n.book_id
        LEFT JOIN entries pov ON pov.id = n.pov_entry_id LEFT JOIN entries loc ON loc.id = n.location_entry_id
        WHERE n.id = ${node_id}`;
      if (!n) throw new Error("capítulo/cena não encontrado");
      let texto = docToMarkdown(n.body);
      if (include_children) {
        const kids = await sql`SELECT title, body FROM manuscript_nodes WHERE parent_id = ${node_id} ORDER BY position, created_at`;
        for (const k of kids) texto += `\n\n## ${k.title}\n\n${docToMarkdown(k.body)}`;
      }
      return ok(`# ${n.title}\n_${n.livro} · ${{ part: "parte", chapter: "capítulo", scene: "cena" }[n.kind]} · ${n.status} · ${n.word_count} palavras${n.pov ? ` · POV: ${n.pov}` : ""}${n.local ? ` · local: ${n.local}` : ""}${n.story_time ? ` · quando: ${n.story_time}` : ""}_\n${n.summary ? `\n**Resumo:** ${n.summary}\n` : ""}${n.notes ? `\n**Notas do autor:** ${n.notes}\n` : ""}\n---\n\n${texto || "(sem texto)"}`);
    });

  tool("manuscript_write", "Gravar capítulo/cena no manuscrito",
    "Cria ou atualiza um capítulo (ou uma cena dentro de um capítulo) no Manuscrito, localizando livro/parte/capítulo pelo TÍTULO e criando o que faltar. O texto vai em Markdown simples (cada linha vira parágrafo; diálogos com travessão). Ao substituir um texto existente, a versão anterior fica guardada no histórico. Use isto para capítulos e cenas — não lore_import.",
    {
      project_id: z.string().uuid(),
      book: z.string().optional().describe("título do livro (padrão: o primeiro; cria se não existir)"),
      part: z.string().optional().describe("título da parte (opcional)"),
      chapter: z.string().min(1).describe("título do capítulo, ex.: 'Capítulo 3 — O porto'"),
      scene: z.string().optional().describe("título da cena dentro do capítulo (opcional)"),
      body: z.string().optional().describe("texto em Markdown simples"),
      mode: z.enum(["replace", "append", "keep"]).optional().describe("se já houver texto: replace (padrão) substitui; append acrescenta ao final; keep não mexe no texto"),
      summary: z.string().optional(),
      status: z.enum(["idea", "draft", "revision", "final"]).optional(),
      pov: z.string().optional().describe("título da ficha do personagem do ponto de vista"),
      location: z.string().optional().describe("título da ficha do local"),
      story_time: z.string().optional().describe("quando acontece, no calendário do mundo"),
      notes: z.string().optional(),
    },
    WRITE, async (a) => ok(await manuscriptWrite(a)));

  return server;
}

// ══ importação de histórias: helpers ═══════════════════════════════════════
const ENTRY_TYPES = [
  "character", "location", "region", "faction", "item", "magic_system",
  "species", "creature", "deity", "religion", "event", "lore",
  "language", "scene", "chapter", "note",
];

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
    if (!AI_KEY) report.avisos.push("embed pedido, mas OPENROUTER_API_KEY não está configurada no mcp");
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

// ── HTTP ────────────────────────────────────────────────────────────────────
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "4mb" }));

const secretOk = (s) => {
  const a = Buffer.from(String(s ?? ""));
  const b = Buffer.from(MCP_SECRET);
  return a.length === b.length && timingSafeEqual(a, b);
};

app.get("/healthz", (_req, res) => res.json({ ok: true }));

app.post("/mcp/:secret", async (req, res) => {
  if (!secretOk(req.params.secret)) return res.status(404).json({ error: "not_found" });
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error("mcp error", e);
    if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "internal error" }, id: null });
  }
});

app.all("/mcp/:secret", (req, res) => {
  if (!secretOk(req.params.secret)) return res.status(404).json({ error: "not_found" });
  res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
});

app.use((_req, res) => res.status(404).json({ error: "not_found" }));

app.listen(PORT, "0.0.0.0", () => console.log(`Loregrid MCP ouvindo na porta ${PORT} (endpoint /mcp/<segredo>)`));
