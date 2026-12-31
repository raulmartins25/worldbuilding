// Cenas de luta: a diretriz de combate em três registros (Crua, Cinematográfica, Por dentro). O Condutor pergunta ao autor
// como são as lutas do livro (tópico estilo.combate); a decisão vira uma ficha com o campo "tipo_de_cena": "luta", que o
// Arquiteto usa para marcar as cenas e que o Escritor, os revisores e o Editor-chefe recebem só nas cenas de luta.
import { sql } from "../db/raw";

export const COMBAT_KEY = "estilo.combate";
export const COMBAT_TITLE = "Diretriz de combate (3 registros)";

export const REGISTERS = [
  { rotulo: "Crua", como: "sobrevivência, erro e corpo: câmera colada, espaço apertado, golpe que falha, arma que prende, sem coreografia" },
  { rotulo: "Cinematográfica", como: "espaço claro e causa e efeito: o leitor vê o lugar, as distâncias e o relógio apertando, e um golpe puxa o outro" },
  { rotulo: "Por dentro", como: "decisão e custo humano: poucos golpes, e o peso está no que a pessoa protege, perde ou escolhe" },
];

const DIRECTIVE = `Não misture estilos na mesma frase nem use rótulos emocionais para gerar impacto. Opere por bloco de ação, escolhendo UM registro dominante por vez e trocando apenas quando o gatilho acontecer.
# 1. CRUA (sobrevivência, erro e corpo)
- Use quando: emboscada, espaço apertado, plano quebrado, desvantagem física, exaustão ou violência sem glamour.
- Câmera: colada no corpo e no ponto cego. Sem mapa geral do ambiente: basta o que o corpo alcança.
- Sintaxe: frases curtas e diretas, mas inteiras; verbos de impacto, atrito e falha (emperrar, escorregar, ceder, bater onde deu).
- Detalhe obrigatório: peso, falta de espaço, erro motor, desconforto físico ou consequência no próprio corpo (gosto de sangue, dor que sobe, vômito, arma presa).
- Proibido: coreografia limpa, contar vantagens táticas ou explicar o ângulo de cada golpe.
# 2. CINEMATOGRÁFICA (espaço claro e cadeia causa-efeito)
- Use quando: confronto planejado, uso técnico do terreno, das armas ou da magia, luta em grupo, coordenação tática ou ameaça com relógio visível (sinal, reforço, travessia).
- Câmera: aberta o suficiente para o leitor enxergar obstáculos, distâncias e flancos logo nas primeiras 2 ou 3 frases.
- Sintaxe: frases encadeadas em causa e efeito. Cada ação do personagem gera resposta imediata do oponente ou do terreno.
- Detalhe obrigatório: um marcador espacial ou temporal recorrente (som, luz, distância, estado do terreno) que mostra se o relógio está apertando.
- Proibido: abstração vaga ("lutaram ferozmente"), golpes soltos sem posição de partida e de chegada, e digressões internas no meio da sequência.
# 3. POR DENTRO (decisão e custo humano)
- Use quando: segurar posição ou sacrificar algo, inimigo humanizado ou conhecido, vínculo pessoal em risco, linha moral cruzada ou embate de coerção e poder com poucos golpes.
- Câmera: ancorada no que o personagem quer proteger, perder ou impedir. A ação física é moldura para a escolha.
- Sintaxe: cadência desigual, com frases de constatação seca antes ou depois de uma ação decisiva. Constatação é um fato, e não frase de efeito.
- Detalhe obrigatório: a emoção e o peso moral entram por objetos concretos, nomes ou reações involuntárias do corpo, nunca por análise longa ou resumo do sentimento.
- Proibido: monólogo filosófico enquanto a lâmina desce, discurso motivacional, e justificar ou suavizar atos frios.
# Regras de troca de marcha
- Limite: 1 a 2 trocas por cena inteira. Nunca alterne a cada parágrafo.
- Cinematográfica para Crua: quando o plano quebra, o espaço fecha, a arma engancha ou entra desgaste ou erro grave.
- Cinematográfica ou Crua para Por dentro: no instante da escolha irreversível, quando alguém importante entra no campo de visão ou de som, ou no rescaldo imediato.
- Crua para Cinematográfica: só se o personagem realmente conquistar respiro, distância ou controle do terreno.
# Veto anti-IA em combate
- Não use: "a adrenalina subiu", "o tempo pareceu parar", "instinto assumiu o controle", "olhos cheios de determinação", "um arrepio percorreu sua espinha".
- Não descreva emoção por adjetivo solto ("desesperado", "brutal", "implacável") quando uma ação física ou uma escolha mostra isso.
- Trate a magia ou o poder como esforço e custo físico e tático concreto, nunca como efeito luminoso ou poder gratuito.
- Nem toda troca de golpes fecha limpa: inclua falhas, armas presas, atrasos e decisões ruins quando coerentes com o estado do personagem.`;

const p = (t: string) => ({ type: "paragraph", content: [{ type: "text", text: t }] });
const h = (t: string) => ({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: t }] });
/** A ficha: primeiro o que o autor escolheu para este livro, depois a diretriz. */
export function combatDoc(choice: string) {
  const content: any[] = [h("O que o autor escolheu para este livro (vale mais que o resto)"), ...choice.split(/\n+/).map((x) => x.trim()).filter(Boolean).map(p)];
  for (const l of DIRECTIVE.split("\n")) {
    if (l.startsWith("- ")) {
      const last = content[content.length - 1];
      const li = { type: "listItem", content: [p(l.slice(2))] };
      if (last?.type === "bulletList") last.content.push(li); else content.push({ type: "bulletList", content: [li] });
    } else content.push(l.startsWith("# ") ? h(l.slice(2)) : p(l));
  }
  return { type: "doc", content };
}
/** "Sem cenas de luta": o autor decidiu que o livro não tem combate. */
export const noCombat = (body: string) => /^\s*(?:o livro )?(?:sem|n[ãa]o (?:tem|h[áa]|ter[áa])) (?:cenas? de )?(?:luta|combate)/i.test(body);

/** A decisão estilo.combate vira (ou atualiza) a ficha da diretriz. Uma diretriz escrita à mão pelo autor nunca é mexida. */
export async function syncCombatFromBible(projectId: string, key: string) {
  if (key !== COMBAT_KEY) return;
  const [it] = await sql`SELECT body FROM bible_items WHERE project_id = ${projectId} AND key = ${key} AND status = 'decidido'`;
  const rows = await sql`SELECT id, metadata->>'origem' AS origem, status::text AS status FROM entries WHERE project_id = ${projectId} AND lower(metadata->>'tipo_de_cena') = 'luta'`;
  if (rows.some((r) => r.origem !== "condutor" && r.status !== "archived")) return;
  const mine = rows.find((r) => r.origem === "condutor");
  const body = String(it?.body ?? "").trim();
  if (!body || noCombat(body)) {
    if (mine) await sql`UPDATE entries SET status = 'archived', updated_at = now() WHERE id = ${mine.id}`;
    return;
  }
  const doc = combatDoc(body);
  const summary = body.split("\n")[0].slice(0, 300);
  if (mine) { await sql`UPDATE entries SET body = ${sql.json(doc as never)}, summary = ${summary}, status = 'canon', updated_at = now() WHERE id = ${mine.id}`; return; }
  await sql.begin(async (tx) => {
    const [pr] = await tx`SELECT user_id FROM projects WHERE id = ${projectId}`;
    const [e] = await tx`INSERT INTO entries (user_id, project_id, type, title, summary, body, status, importance, metadata)
      VALUES (${pr.user_id}, ${projectId}, 'note', ${COMBAT_TITLE}, ${summary}, ${tx.json(doc as never)}, 'canon', 5, ${tx.json({ tipo_de_cena: "luta", origem: "condutor" } as never)}) RETURNING id`;
    const [board] = await tx`SELECT id FROM boards WHERE project_id = ${projectId} ORDER BY created_at LIMIT 1`;
    if (board) {
      const [{ n }] = await tx`SELECT count(*)::int AS n FROM board_nodes WHERE board_id = ${board.id}`;
      await tx`INSERT INTO board_nodes (project_id, board_id, entry_id, kind, x, y) VALUES (${projectId}, ${board.id}, ${e.id}, 'card', ${60 + (n % 5) * 220}, ${60 + Math.floor(n / 5) * 130})`;
    }
  });
}
