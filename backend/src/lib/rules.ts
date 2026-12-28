// Regras aprendidas: cada correção do autor vira uma regra (com escopo, medida e exemplo errado/certo) que os agentes
// de escrita e de revisão seguem. Aqui: o texto injetado nos agentes, a sincronia com a bíblia, a comparação entre a
// versão da IA e o texto editado pelo autor, e as instruções do agente que formula as regras.
import { sql } from "../db/raw";
import type { AgentConfig } from "./agentRunner";
import { JSON_ONLY } from "./jsonAgent";

export interface StyleRule { id: string; rule: string; scope: string; scope_value: string; intensity: string; wrong: string; right_text: string; why: string; }

/** Agentes que recebem as regras aprendidas. */
export const RULE_AGENTS = new Set(["writer", "chief_editor", "selection", "planner", "prose", "dialogue", "architect", "analyst"]);

export function rulesBlock(rules: StyleRule[]) {
  if (!rules.length) return "";
  const lines = rules.map((r) => {
    const scope = r.scope === "personagem" && r.scope_value ? ` (só para ${r.scope_value})` : r.scope === "cena" && r.scope_value ? ` (só em cenas de ${r.scope_value})` : "";
    return `- [${r.intensity === "sempre" ? "sempre" : "com medida"}] ${r.rule}${scope}${r.wrong ? `\n  Errado: ${r.wrong}` : ""}${r.right_text ? `\n  Certo: ${r.right_text}` : ""}`;
  });
  return `## Regras aprendidas com as correções do autor (valem mais que o seu gosto)\n${lines.join("\n")}\n` +
    "Aplique cada regra com medida: corrigir o problema não é repetir a regra em toda frase (ex.: \"nomeie as coisas\" não é nomear tudo o tempo todo). As marcadas \"sempre\" não têm exceção.";
}

export async function activeRules(projectId: string): Promise<StyleRule[]> {
  return (await sql`SELECT id, rule, scope, scope_value, intensity, wrong, right_text, why FROM style_rules
    WHERE project_id = ${projectId} AND status = 'ativa' ORDER BY created_at`) as unknown as StyleRule[];
}

/** Uma regra de estilo decidida na conversa (estilo.regra.*) vale como regra aprendida; arquivada ou desfeita, sai. */
export async function syncRuleFromBible(projectId: string, key: string) {
  if (!key.startsWith("estilo.regra.")) return;
  const [it] = await sql`SELECT title, body FROM bible_items WHERE project_id = ${projectId} AND key = ${key} AND status = 'decidido'`;
  if (!it) { await sql`UPDATE style_rules SET status = 'desativada', updated_at = now() WHERE project_id = ${projectId} AND bible_key = ${key}`; return; }
  const body = String(it.body);
  const wrong = body.match(/Errado:\s*([\s\S]*?)(?=\s*Certo:|$)/i)?.[1]?.trim() ?? "";
  const right = body.match(/Certo:\s*([\s\S]*)$/i)?.[1]?.trim() ?? "";
  const rule = body.replace(/\s*Errado:[\s\S]*$/i, "").trim() || String(it.title);
  await sql`INSERT INTO style_rules (project_id, rule, wrong, right_text, source, status, bible_key, intensity)
    VALUES (${projectId}, ${rule}, ${wrong}, ${right}, 'condutor', 'ativa', ${key}, 'com_medida')
    ON CONFLICT (project_id, bible_key) WHERE bible_key IS NOT NULL DO UPDATE SET rule = EXCLUDED.rule, wrong = EXCLUDED.wrong, right_text = EXCLUDED.right_text, status = 'ativa', updated_at = now()`;
}

// ───────────── comparação: versão da IA × texto do autor ─────────────
const paras = (t: string) => t.replace(/\r/g, "").split(/\n\s*\n|\n/).map((p) => p.trim()).filter((p) => p.length > 0);
const norm = (s: string) => s.toLowerCase().replace(/[“”«»"']/g, '"').replace(/\s+/g, " ").trim();

/** Pares (antes → depois) dos parágrafos que o autor mudou, por maior subsequência comum de parágrafos. */
export function editedPairs(ai: string, mine: string, max = 40) {
  const a = paras(ai), b = paras(mine);
  const A = a.map(norm), B = b.map(norm);
  const n = a.length, m = b.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: { antes: string; depois: string }[] = [];
  let i = 0, j = 0, ra: string[] = [], rb: string[] = [];
  const flush = () => {
    if (ra.length || rb.length) {
      // pareia o que saiu com o que entrou, um a um; o resto vai como removido/adicionado
      const k = Math.max(ra.length, rb.length);
      for (let x = 0; x < k; x++) out.push({ antes: ra[x] ?? "", depois: rb[x] ?? "" });
      ra = []; rb = [];
    }
  };
  while (i < n && j < m) {
    if (A[i] === B[j]) { flush(); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) ra.push(a[i++]);
    else rb.push(b[j++]);
  }
  while (i < n) ra.push(a[i++]);
  while (j < m) rb.push(b[j++]);
  flush();
  // o que importa são as reescritas; trechos só apagados ou só acrescentados ensinam menos, mas entram se couber
  const rewrites = out.filter((p) => p.antes && p.depois);
  const rest = out.filter((p) => !(p.antes && p.depois));
  return [...rewrites, ...rest].slice(0, max).map((p) => ({ antes: p.antes.slice(0, 1500), depois: p.depois.slice(0, 1500) }));
}

const RULE_FORMAT = `{"regras":[{"regra":"a regra, em uma frase imperativa","escopo":"geral|personagem|cena","alvo":"nome do personagem ou tipo de cena (vazio se geral)","intensidade":"sempre|com_medida","errado":"exemplo curto do erro (do texto)","certo":"o mesmo trecho corrigido (como o autor fez)","por_que":"o que o autor quis, em 1 frase"}]}`;

export function learnMessages(cfg: AgentConfig, pairs: { antes: string; depois: string }[], existing: StyleRule[]) {
  const system = [
    "Você estuda as correções que um autor fez num capítulo escrito por IA, para que os agentes não repitam os mesmos erros. Compare cada trecho ANTES (da IA) com o DEPOIS (do autor) e descubra o PADRÃO por trás das mudanças.",
    "Regras: só proponha uma regra quando a correção revelar uma preferência que vai se repetir (estilo, voz, diálogo, ritmo, vocabulário, lógica do mundo); ignore correções de digitação, mudanças de enredo pontuais e trocas que não generalizam. " +
      "Junte correções parecidas numa regra só. Use exemplos reais dos trechos. Se a regra só vale para um personagem ou um tipo de cena, diga no escopo. \"sempre\" só quando o autor foi categórico; senão \"com_medida\". " +
      "Não repita regras que já existem (lista abaixo); se uma correção reforça uma existente, não proponha de novo. No máximo 6 regras.",
    `${JSON_ONLY} Formato: ${RULE_FORMAT}`,
  ].join("\n\n");
  const user = [
    existing.length ? `## Regras que já existem\n${existing.map((r) => `- ${r.rule}`).join("\n")}` : "",
    `## Correções do autor\n${pairs.map((p, i) => `### ${i + 1}\nANTES: ${p.antes || "(não existia)"}\nDEPOIS: ${p.depois || "(apagado)"}`).join("\n\n")}`,
  ].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

export function teachMessages(cfg: AgentConfig, text: string, example: string, existing: StyleRule[]) {
  const system = [
    "Você transforma a correção que um autor escreveu em regras claras para os agentes de escrita de um romance. Mantenha a intenção do autor, sem ampliar. " +
      "Se ele deu um exemplo, use; se não, crie um exemplo curto de errado e certo coerente com a correção. Uma a três regras.",
    `${JSON_ONLY} Formato: ${RULE_FORMAT}`,
  ].join("\n\n");
  const user = [existing.length ? `## Regras que já existem\n${existing.map((r) => `- ${r.rule}`).join("\n")}` : "", `## O autor disse\n${text}`, example ? `## Exemplo do autor\n${example}` : ""].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

export function normRules(v: unknown) {
  return (Array.isArray(v) ? v : []).filter((r: any) => r?.regra).slice(0, 6).map((r: any) => ({
    rule: String(r.regra).trim().slice(0, 600),
    scope: ["geral", "personagem", "cena"].includes(r.escopo) ? r.escopo : "geral",
    scope_value: String(r.alvo ?? "").trim().slice(0, 120),
    intensity: r.intensidade === "sempre" ? "sempre" : "com_medida",
    wrong: String(r.errado ?? "").trim().slice(0, 1200), right_text: String(r.certo ?? "").trim().slice(0, 1200), why: String(r.por_que ?? "").trim().slice(0, 600),
  }));
}
