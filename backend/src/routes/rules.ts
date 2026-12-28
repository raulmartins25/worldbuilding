// Regras aprendidas (listar, criar, editar, aprovar, desativar; formular com a IA; aprender com as edições do autor)
// e a propagação de mudanças (ver o que uma alteração da bíblia afeta e aplicar cada correção).
import { noOpenHandoff } from "../lib/handoff";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError, requireProject } from "../lib/guard";
import { agentConfig } from "../lib/agentRunner";
import { parseJson, runJsonAgent } from "../lib/jsonAgent";
import { activeRules, editedPairs, learnMessages, normRules, teachMessages, type StyleRule } from "../lib/rules";
import { normalizeBrief } from "../lib/outline";
import { docText } from "./manuscript";

const ruleBody = z.object({
  rule: z.string().trim().min(3).max(600), scope: z.enum(["geral", "personagem", "cena"]).default("geral"), scope_value: z.string().max(120).default(""),
  intensity: z.enum(["sempre", "com_medida"]).default("com_medida"), wrong: z.string().max(1200).default(""), right_text: z.string().max(1200).default(""), why: z.string().max(600).default(""),
});
const RULE_COLS = sql`id, rule, scope, scope_value, intensity, wrong, right_text, why, source, status, bible_key, node_id, created_at`;

export async function rulesRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/projects/:pid/rules", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    return { rules: await sql`SELECT ${RULE_COLS} FROM style_rules WHERE project_id = ${pid} ORDER BY (status = 'proposta') DESC, (status = 'desativada'), created_at DESC` };
  });

  app.post("/projects/:pid/rules", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const b = ruleBody.parse(req.body);
    const [r] = await sql`INSERT INTO style_rules (project_id, rule, scope, scope_value, intensity, wrong, right_text, why, source, status)
      VALUES (${pid}, ${b.rule}, ${b.scope}, ${b.scope_value}, ${b.intensity}, ${b.wrong}, ${b.right_text}, ${b.why}, 'autor', 'ativa') RETURNING ${RULE_COLS}`;
    return { rule: r };
  });

  app.put("/projects/:pid/rules/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    const b = ruleBody.partial().extend({ status: z.enum(["ativa", "proposta", "desativada"]).optional() }).parse(req.body);
    const [cur] = await sql`SELECT * FROM style_rules WHERE id = ${id} AND project_id = ${pid}`;
    if (!cur) throw httpError(404, "Regra não encontrada.");
    await sql`UPDATE style_rules SET rule = ${b.rule ?? cur.rule}, scope = ${b.scope ?? cur.scope}, scope_value = ${b.scope_value ?? cur.scope_value}, intensity = ${b.intensity ?? cur.intensity},
      wrong = ${b.wrong ?? cur.wrong}, right_text = ${b.right_text ?? cur.right_text}, why = ${b.why ?? cur.why}, status = ${b.status ?? cur.status}, updated_at = now() WHERE id = ${id}`;
    return { ok: true };
  });

  app.delete("/projects/:pid/rules/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    await sql`DELETE FROM style_rules WHERE id = ${id} AND project_id = ${pid}`;
    return { ok: true };
  });

  // o autor escreve a correção em palavras; a IA formula a(s) regra(s) — volta como sugestão, nada é gravado
  app.post("/projects/:pid/rules/formulate", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const b = z.object({ text: z.string().trim().min(5).max(3000), example: z.string().max(3000).default("") }).parse(req.body);
    const cfg = await agentConfig(pid, "learner");
    const r = await runJsonAgent(cfg, teachMessages(cfg, b.text, b.example, await activeRules(pid)), { projectId: pid, userId: req.user.sub, action: "rules_formulate", maxTokens: 2500 });
    return { rules: normRules(parseJson<{ regras?: unknown }>(r.text).regras), costUsd: r.costUsd };
  });

  // compara a versão escrita pela IA com o texto atual do autor e propõe regras (ficam como "proposta")
  app.post("/manuscript/nodes/:id/learn", async (req) => {
    const { id } = req.params as { id: string };
    const [n] = await sql`SELECT n.id, n.project_id, n.title, n.body_text FROM manuscript_nodes n JOIN projects p ON p.id = n.project_id WHERE n.id = ${id} AND p.user_id = ${req.user.sub}`;
    if (!n) throw httpError(404, "Capítulo não encontrado.");
    const [v] = await sql`SELECT body, label FROM manuscript_versions WHERE node_id = ${id} AND label IN ('Versão do Editor-chefe', 'Rascunho do Escritor')
      ORDER BY (label = 'Versão do Editor-chefe') DESC, created_at DESC LIMIT 1`;
    if (!v) throw httpError(409, "Este capítulo não tem uma versão escrita pela IA para comparar (só capítulos feitos pelo Próximo capítulo têm).");
    const pairs = editedPairs(docText(v.body), String(n.body_text ?? ""));
    if (!pairs.length) throw httpError(409, "Você ainda não mudou nada no texto que a IA escreveu.");
    const pid = n.project_id as string;
    const cfg = await agentConfig(pid, "learner");
    const r = await runJsonAgent(cfg, learnMessages(cfg, pairs, await activeRules(pid)), { projectId: pid, userId: req.user.sub, action: "rules_learn", maxTokens: 4000 });
    const rules = normRules(parseJson<{ regras?: unknown }>(r.text).regras);
    for (const x of rules) {
      await sql`INSERT INTO style_rules (project_id, rule, scope, scope_value, intensity, wrong, right_text, why, source, status, node_id)
        VALUES (${pid}, ${x.rule}, ${x.scope}, ${x.scope_value}, ${x.intensity}, ${x.wrong}, ${x.right_text}, ${x.why}, 'edicao', 'proposta', ${id})`;
    }
    return { proposed: rules.length, compared: pairs.length, costUsd: r.costUsd, base: v.label };
  });

  // ── propagação de mudanças
  app.get("/projects/:pid/impacts", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    await sql`UPDATE change_impacts SET status = 'failed', error = 'interrompido', updated_at = now() WHERE project_id = ${pid} AND status = 'running' AND created_at < now() - interval '15 minutes' AND ${noOpenHandoff(pid)}`;
    return { impacts: await sql`SELECT id, item_key, title, before, after, status, result, cost_usd::float AS cost, error, created_at FROM change_impacts WHERE project_id = ${pid} ORDER BY created_at DESC LIMIT 30` };
  });

  app.get("/projects/:pid/impacts/:id", async (req) => {
    const { pid, id } = req.params as { pid: string; id: string };
    await requireProject(req.user.sub, pid);
    const [i] = await sql`SELECT id, item_key, title, before, after, status, result, cost_usd::float AS cost, error, created_at FROM change_impacts WHERE id = ${id} AND project_id = ${pid}`;
    if (!i) throw httpError(404, "Análise não encontrada.");
    return { impact: i };
  });

  app.post("/projects/:pid/impacts/:id/items/:i", async (req) => {
    const { pid, id, i } = req.params as { pid: string; id: string; i: string };
    await requireProject(req.user.sub, pid);
    const b = z.object({ action: z.enum(["aplicar", "ignorar"]) }).parse(req.body);
    const [imp] = await sql`SELECT title, result FROM change_impacts WHERE id = ${id} AND project_id = ${pid} AND status = 'done'`;
    const itens = (imp?.result?.itens ?? []) as any[];
    const it = itens[Number(i)];
    if (!imp || !it) throw httpError(404, "Item não encontrado.");
    if (it.estado !== "pendente") throw httpError(409, "Este item já foi decidido.");
    let estado = "ignorado";
    if (b.action === "aplicar") {
      const c = it.correcao ?? {};
      const mark = `Atualizado pela mudança em "${imp.title}"`;
      if (it.tipo === "cena") {
        const [s] = await sql`SELECT brief FROM outline_scenes WHERE id = ${it.ref} AND project_id = ${pid}`;
        if (!s) throw httpError(404, "A cena não existe mais.");
        const allowed = ["local", "quando", "objetivo", "obstaculo", "em_jogo", "virada", "resultado", "saida", "gancho", "revela", "nao_revelar", "regras_mundo", "termos", "tratamento"];
        const patch = Object.fromEntries(Object.entries(c.campos ?? {}).filter(([k, v]) => allowed.includes(k) && typeof v === "string"));
        const br = normalizeBrief({ ...(s.brief as object), ...patch });
        br.ajustes = [...(br.ajustes ?? []), mark];
        await sql`UPDATE outline_scenes SET brief = ${sql.json(br as never)}, status = 'proposta', updated_at = now() WHERE id = ${it.ref}`;
      } else if (it.tipo === "capitulo_planejado") {
        const [ch] = await sql`SELECT notes FROM outline_chapters WHERE id = ${it.ref} AND project_id = ${pid}`;
        if (!ch) throw httpError(404, "O capítulo não existe mais.");
        await sql`UPDATE outline_chapters SET summary = coalesce(${c.resumo ? String(c.resumo) : null}, summary), notes = ${[String(ch.notes ?? "").trim(), `- ${mark}`].filter(Boolean).join("\n")}, status = 'proposta', updated_at = now() WHERE id = ${it.ref}`;
      } else if (it.tipo === "capitulo") {
        // capítulo escrito: vira um comentário na Sala de Revisão, com o trecho e a reescrita, para o autor aplicar no editor
        const [n] = await sql`SELECT id, body_text, word_count FROM manuscript_nodes WHERE id = ${it.ref} AND project_id = ${pid}`;
        if (!n) throw httpError(404, "O capítulo não existe mais.");
        const quote = String(c.trecho ?? "").trim();
        const body = String(n.body_text ?? "");
        const pos = quote ? body.indexOf(quote) : -1;
        const [run] = await sql`INSERT INTO review_runs (project_id, node_id, user_id, status, agents, word_count, finished_at)
          VALUES (${pid}, ${n.id}, ${req.user.sub}, 'done', ${sql.json([{ key: "continuity", status: "done", count: 1, model: "Guardião (mudança na bíblia)" }] as never)}, ${Number(n.word_count) || 0}, now()) RETURNING id`;
        await sql`INSERT INTO review_comments (run_id, project_id, node_id, agent_key, severity, category, quote, message, suggestion, anchored, position)
          VALUES (${run.id}, ${pid}, ${n.id}, 'continuity', 'alta', 'mudança na bíblia', ${quote || null}, ${`${it.problema} (${mark}.)`}, ${c.substituicao ? String(c.substituicao) : null}, ${pos >= 0}, ${Math.max(0, pos)})`;
        estado = "na revisão";
      } else if (it.tipo === "ficha") {
        const [e] = await sql`SELECT body FROM entries WHERE id = ${it.ref} AND project_id = ${pid}`;
        if (!e) throw httpError(404, "A ficha não existe mais.");
        const doc = e.body?.type === "doc" && Array.isArray(e.body.content) ? e.body : { type: "doc", content: [] as unknown[] };
        const para = { type: "paragraph", content: [{ type: "text", text: `${mark}: `, marks: [{ type: "bold" }] }, { type: "text", text: String(c.nota ?? it.problema) }] };
        await sql`UPDATE entries SET body = ${sql.json({ ...doc, content: [...doc.content, para] } as never)}, updated_at = now() WHERE id = ${it.ref}`;
      }
      if (estado === "ignorado") estado = "aplicado";
    }
    itens[Number(i)] = { ...it, estado };
    await sql`UPDATE change_impacts SET result = ${sql.json({ ...imp.result, itens } as never)}, updated_at = now() WHERE id = ${id}`;
    return { ok: true, estado };
  });
}

export type { StyleRule };
