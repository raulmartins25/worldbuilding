// "Analisar com IA": as notas que o autor deixou em trechos do capítulo viram análise + propostas de solução.
import type { ReviewContext } from "./review";
import { parseJson } from "./jsonAgent";

export interface NoteRow { id: string; quote: string; note: string; }
export interface NoteProposal { titulo: string; explicacao: string; texto: string; }
export interface NoteAnalysis { nota: number; analise: string; propostas: NoteProposal[]; }

export function notesPrompt(ctx: ReviewContext, notes: NoteRow[], author: string) {
  const system = [
    "Você é o ANALISTA de um romance em português do Brasil. O autor marcou trechos do capítulo e deixou uma nota em cada um dizendo o que o incomoda, " +
      "o que quer mudar ou uma dúvida. Para cada nota: entenda o problema no contexto do capítulo e do livro, explique em poucas frases o que está acontecendo " +
      "(a causa, não só o sintoma) e proponha soluções concretas.",
    `## Regras
- Responda TODAS as notas, na ordem, usando o número de cada uma.
- "analise": 2 a 4 frases diretas. Se a nota for uma pergunta, responda a pergunta aqui. Se o autor estiver pedindo algo que contradiz o livro (fichas, regras do mundo, continuidade), diga com franqueza e mostre o custo.
- "propostas": de 1 a 3 soluções em DIREÇÕES diferentes (não três variações da mesma ideia), a melhor primeiro.
  - "titulo": 2 a 6 palavras.
  - "explicacao": 1 ou 2 frases: o que muda e por que resolve a nota.
  - "texto": a reescrita COMPLETA do trecho marcado, pronta para substituir o original (pode ficar maior ou menor, pode virar mais de uma frase). Mantenha a voz do autor, os nomes e os fatos do livro. Se a solução não for trocar o trecho (ex.: mudar outra cena, cortar um capítulo, reordenar), deixe "texto" vazio e diga na explicação onde e o que mudar.
- Sem elogios, sem rodeios.
- Responda SOMENTE com JSON válido, sem Markdown e sem texto fora dele:
{"itens":[{"nota":1,"analise":"…","propostas":[{"titulo":"…","explicacao":"…","texto":"…"}]}]}`,
    author,
  ].filter(Boolean).join("\n\n");
  const blocks: (string | false)[] = [
    `## Onde estamos\n${ctx.where}`,
    !!ctx.previous && `## O que aconteceu antes (resumos)\n${ctx.previous.slice(-6000)}`,
    !!ctx.next && `## O que vem depois\n${ctx.next}`,
    !!ctx.characters && `## Personagens citados\n${ctx.characters}`,
    !!ctx.cited && `## Fichas do mundo citadas\n${ctx.cited}`,
    !!ctx.rules && `## Regras do mundo\n${ctx.rules}`,
    !!ctx.story && `## Continuidade registrada na Estrutura\n${ctx.story}`,
    `## CAPÍTULO (${ctx.kind} "${ctx.title}")\n${ctx.text}`,
    `## NOTAS DO AUTOR\n${notes.map((n, i) => `### Nota ${i + 1}\nTrecho marcado: "${n.quote}"\nNota: ${n.note}`).join("\n\n")}`,
  ];
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: blocks.filter(Boolean).join("\n\n") }];
}

export function parseNotes(raw: string, count: number): NoteAnalysis[] {
  const j = parseJson<{ itens?: unknown[] }>(raw);
  const out: NoteAnalysis[] = [];
  for (const it of Array.isArray(j.itens) ? j.itens : []) {
    const o = it as Record<string, unknown>;
    const nota = Number(o.nota);
    if (!Number.isInteger(nota) || nota < 1 || nota > count) continue;
    const props = (Array.isArray(o.propostas) ? o.propostas : []).slice(0, 3).map((p) => {
      const q = p as Record<string, unknown>;
      return { titulo: String(q.titulo ?? "").trim().slice(0, 120), explicacao: String(q.explicacao ?? "").trim().slice(0, 1500), texto: String(q.texto ?? "").trim().slice(0, 4000) };
    }).filter((p) => p.titulo || p.explicacao || p.texto);
    out.push({ nota, analise: String(o.analise ?? "").trim().slice(0, 2500), propostas: props });
  }
  return out;
}
