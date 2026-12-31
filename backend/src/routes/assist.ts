// IA na seleção: reescrever, expandir, encurtar, versões, corrigir, instrução livre e "continuar daqui",
// sempre usando o modelo do agente "selection", o Guia de Estilo e as fichas citadas no trecho.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "../db/raw";
import { httpError, requireProject } from "../lib/guard";
import { agentConfig, authorBlock, runAgent } from "../lib/agentRunner";
import { citedEntries, entityBrief, nodeContext, nodeGuides } from "../lib/storyContext";
import { MODELS } from "../lib/agents";

const ACTIONS = {
  rewrite: "Reescreva o TRECHO melhorando a prosa (clareza, ritmo, escolha de palavras), sem mudar o que acontece, quem fala, o ponto de vista nem o tempo verbal.",
  expand: "Expanda o TRECHO para cerca de 1,5 a 2 vezes o tamanho: mais detalhes concretos, sensações, gestos e interioridade do ponto de vista. Não acrescente acontecimentos novos à trama.",
  shorten: "Encurte o TRECHO para mais ou menos metade, mantendo o essencial, as falas importantes e a voz.",
  variants: "Escreva 3 versões alternativas do TRECHO, bem diferentes entre si no tratamento (por exemplo: uma mais enxuta, uma mais lírica/sensorial, uma mais tensa), todas fiéis ao que acontece.",
  fix: "Corrija SOMENTE ortografia, acentuação, concordância, regência, crase e pontuação do TRECHO. Não troque palavras por gosto, não mude o estilo nem a ordem das frases.",
  sensory: "Torne o TRECHO mais vívido: imagens concretas, os cinco sentidos, mostrar em vez de contar. Mantenha o tamanho parecido e os mesmos acontecimentos.",
  dialogue: "Melhore o diálogo do TRECHO: falas mais naturais, cada personagem com a voz coerente com a ficha, menos explicação dentro das falas, tags de fala simples e travessão (—) no padrão brasileiro.",
  custom: "Aplique ao TRECHO o pedido do autor abaixo.",
  continue: "Continue a história a partir do ponto marcado como CURSOR, com 1 a 3 parágrafos (cerca de 150 a 300 palavras), na mesma voz, ponto de vista e tempo verbal. Não resolva o capítulo inteiro: avance só o próximo passo natural.",
} as const;
type Action = keyof typeof ACTIONS;

const LABEL: Record<Action, string> = {
  rewrite: "Reescrever", expand: "Expandir", shorten: "Encurtar", variants: "3 versões", fix: "Corrigir português",
  sensory: "Mais vívido", dialogue: "Melhorar diálogo", custom: "Pedido livre", continue: "Continuar daqui",
};

const SEP = "=====";

/** Tira cercas de código, rótulos e aspas que alguns modelos põem em volta do texto. */
export function cleanOutput(raw: string, original: string): string {
  let t = raw.replace(/\r\n/g, "\n").trim();
  t = t.replace(/^```[a-z]*\n?/i, "").replace(/\n?```$/, "").trim();
  t = t.replace(/^(aqui est[áa]|segue|texto (reescrito|revisado|corrigido)|vers[ãa]o \d+)[^\n]*:\s*\n+/i, "").trim();
  const quoted = /^["“«].*["”»]$/s.test(t) && !/^["“«]/.test(original.trim());
  if (quoted) t = t.slice(1, -1).trim();
  return t.replace(/\n{3,}/g, "\n\n");
}

export function splitVariants(raw: string, original: string): string[] {
  const parts = raw.split(new RegExp(`^\\s*${SEP}+\\s*$`, "m")).map((p) => cleanOutput(p, original)).filter((p) => p.length > 0);
  return parts.slice(0, 3);
}

export async function assistRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.post("/projects/:pid/assist/selection", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const b = z.object({
      action: z.enum(Object.keys(ACTIONS) as [Action, ...Action[]]),
      nodeId: z.string().uuid().nullable().optional(),
      text: z.string().max(15000).default(""),
      before: z.string().max(8000).default(""),
      after: z.string().max(3000).default(""),
      instruction: z.string().max(1500).optional(),
    }).parse(req.body);
    const isContinue = b.action === "continue";
    if (!isContinue && !b.text.trim()) throw httpError(400, "Selecione um trecho do texto primeiro.");
    if (b.action === "custom" && !b.instruction?.trim()) throw httpError(400, "Escreva o que a IA deve fazer com o trecho.");
    if (b.nodeId) {
      const [ok] = await sql`SELECT 1 FROM manuscript_nodes WHERE id = ${b.nodeId} AND project_id = ${pid}`;
      if (!ok) throw httpError(404, "node_not_found");
    }

    const cfg = await agentConfig(pid, "selection");
    const where = await nodeContext(pid, b.nodeId);
    const cited = await citedEntries(pid, `${b.before.slice(-3000)}\n${b.text}\n${b.after}`);
    const ids = [...new Set([where.povId, where.locationId, ...cited.map((c) => c.entry.id)].filter(Boolean) as string[])].slice(0, 14);
    const brief = await entityBrief(pid, ids);
    const guides = b.action === "fix" ? "" : await nodeGuides(pid, b.nodeId);

    const system = [
      "Você é um coautor literário experiente trabalhando no manuscrito de um romance em português do Brasil.",
      "Regras fixas:",
      "- Respeite os fatos do mundo descritos nas fichas; nunca contradiga nomes, relações, idades, regras de magia ou quem sabe o quê.",
      "- Mantenha o ponto de vista, o tempo verbal, a pessoa narrativa e a voz do texto ao redor.",
      "- Diálogos com travessão (—), no padrão brasileiro.",
      "- Evite clichês e vícios de texto de IA: nada de \"um arrepio percorreu sua espinha\", \"o peso das palavras\", tríades de adjetivos, frases de efeito no fim de cada parágrafo.",
      "- Responda SOMENTE com o texto final, sem comentários, títulos, aspas em volta ou Markdown. Separe parágrafos com uma linha em branco.",
      b.action === "variants" ? `- Separe as 3 versões com uma linha contendo apenas ${SEP}.` : "",
      authorBlock(b.action === "fix" ? { ...cfg, dialogueRule: false, learnedRules: "", styleExtras: "" } : cfg), // corrigir português não mexe no estilo
      guides && `\n## Instruções do autor para tipos de cena deste capítulo\nSiga-as só se o trecho for de um destes tipos (ex.: uma luta) e mantenha o registro em que ele está, salvo pedido do autor.\n\n${guides}`,
    ].filter(Boolean).join("\n");

    const user = [
      where.text && `## Onde estamos\n${where.text}`,
      brief && `## Fichas do mundo citadas aqui\n${brief}`,
      b.before.trim() && `## Texto anterior (só para contexto, não reescreva)\n…${b.before.slice(-6000)}`,
      isContinue ? "## CURSOR (continue a partir daqui)" : `## TRECHO\n${b.text}`,
      b.after.trim() && `## Texto seguinte (só para contexto, não reescreva)\n${b.after.slice(0, 2500)}…`,
      `## Tarefa\n${ACTIONS[b.action]}`,
      b.instruction?.trim() && `Pedido do autor: ${b.instruction.trim()}`,
      isContinue && b.after.trim() ? "Atenção: o que você escrever vai entrar ANTES do texto seguinte, então precisa encaixar nele." : "",
    ].filter(Boolean).join("\n\n");

    const run = await runAgent(cfg, [{ role: "system", content: system }, { role: "user", content: user }], {
      projectId: pid, userId: req.user.sub, action: b.action,
      maxTokens: b.action === "variants" ? 12000 : 8000,
    });
    const suggestions = b.action === "variants" ? splitVariants(run.text, b.text) : [cleanOutput(run.text, b.text)];
    if (!suggestions.length || !suggestions[0]) throw httpError(502, "A IA respondeu vazio. Tente de novo.");

    return {
      action: b.action, label: LABEL[b.action], suggestions,
      model: run.model, modelLabel: MODELS[run.model]?.label ?? run.model, usedFallback: run.usedFallback,
      tokensIn: run.tokensIn, tokensOut: run.tokensOut, costUsd: run.costUsd, ms: run.ms,
      context: cited.slice(0, 14).map((c) => c.entry.title),
    };
  });

  // gasto com IA no mundo (últimos 30 dias), por agente
  app.get("/projects/:pid/ai-usage", async (req) => {
    const { pid } = req.params as { pid: string };
    await requireProject(req.user.sub, pid);
    const rows = await sql`
      SELECT agent_key, count(*)::int AS calls, count(*) FILTER (WHERE NOT ok)::int AS failures,
             coalesce(sum(tokens_in), 0)::int AS tokens_in, coalesce(sum(tokens_out), 0)::int AS tokens_out,
             coalesce(sum(cost_usd), 0)::float AS cost_usd
      FROM ai_runs WHERE project_id = ${pid} AND created_at > now() - interval '30 days'
      GROUP BY agent_key`;
    const total = rows.reduce((s, r) => s + Number(r.cost_usd), 0);
    return { days: 30, totalUsd: total, byAgent: rows };
  });
}
