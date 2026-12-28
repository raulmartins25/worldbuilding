// "Analisar com IA": as notas que o autor deixou em trechos do capítulo viram análise + propostas de solução.
import type { ReviewContext } from "./review";
import { parseJson } from "./jsonAgent";

export interface NoteRow { id: string; quote: string; note: string; }
export interface NoteProposal { titulo: string; explicacao: string; texto: string; applied?: boolean; }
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

export interface ThreadMsg { role: "author" | "ai"; text: string; proposals?: NoteProposal[]; }

/** Um comentário (conversa presa a um trecho): a IA responde a última mensagem do autor, com propostas aplicáveis. */
export function threadPrompt(ctx: ReviewContext, quote: string, thread: ThreadMsg[], author: string) {
  const system = [
    "Você é o ANALISTA de um romance em português do Brasil e está respondendo a um COMENTÁRIO que o autor deixou num trecho do capítulo, " +
      "como num comentário do Google Docs. Leia a conversa inteira e responda à última mensagem do autor, no contexto do capítulo e do livro.",
    `## Regras
- "resposta": 2 a 5 frases diretas, conversando com o autor. Explique a causa do problema (não só o sintoma). Se for uma pergunta, responda. Se o autor pedir algo que contradiz o livro (fichas, regras do mundo, continuidade), diga com franqueza e mostre o custo. Sem elogios.
- "propostas": de 0 a 3 soluções em DIREÇÕES diferentes, a melhor primeiro (0 quando a mensagem pedir só uma explicação ou opinião).
  - "titulo": 2 a 6 palavras. "explicacao": 1 ou 2 frases sobre o que muda e por que resolve.
  - "texto": a reescrita COMPLETA do trecho comentado, pronta para substituir o original (pode ficar maior ou menor). Mantenha a voz do autor, os nomes e os fatos do livro. Se a solução não for trocar o trecho (mudar outra cena, reordenar, cortar), deixe "texto" vazio e diga na explicação onde e o que mudar.
- Se o autor já recusou uma proposta na conversa, não a repita.
- Responda SOMENTE com JSON válido, sem Markdown e sem texto fora dele:
{"resposta":"…","propostas":[{"titulo":"…","explicacao":"…","texto":"…"}]}`,
    author,
  ].filter(Boolean).join("\n\n");
  const conv = thread.map((m) => m.role === "author"
    ? `AUTOR: ${m.text}`
    : `VOCÊ (IA): ${m.text}${m.proposals?.length ? `\n${m.proposals.map((p, i) => `  Proposta ${i + 1}${p.applied ? " (APLICADA pelo autor)" : ""}: ${p.titulo} — ${p.explicacao}${p.texto ? ` | texto: "${p.texto}"` : ""}`).join("\n")}` : ""}`).join("\n\n");
  const blocks: (string | false)[] = [
    `## Onde estamos\n${ctx.where}`,
    !!ctx.previous && `## O que aconteceu antes (resumos)\n${ctx.previous.slice(-6000)}`,
    !!ctx.next && `## O que vem depois\n${ctx.next}`,
    !!ctx.characters && `## Personagens citados\n${ctx.characters}`,
    !!ctx.cited && `## Fichas do mundo citadas\n${ctx.cited}`,
    !!ctx.rules && `## Regras do mundo\n${ctx.rules}`,
    !!ctx.story && `## Continuidade registrada na Estrutura\n${ctx.story}`,
    `## CAPÍTULO (${ctx.kind} "${ctx.title}")\n${ctx.text}`,
    `## TRECHO COMENTADO\n"${quote}"`,
    `## CONVERSA DO COMENTÁRIO\n${conv}`,
  ];
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: blocks.filter(Boolean).join("\n\n") }];
}

export function parseThreadReply(raw: string): { resposta: string; propostas: NoteProposal[] } {
  const o = parseJson<Record<string, unknown>>(raw);
  const propostas = (Array.isArray(o.propostas) ? o.propostas : []).slice(0, 3).map((p) => {
    const q = p as Record<string, unknown>;
    return { titulo: String(q.titulo ?? "").trim().slice(0, 120), explicacao: String(q.explicacao ?? "").trim().slice(0, 1500), texto: String(q.texto ?? "").trim().slice(0, 4000) };
  }).filter((p) => p.titulo || p.explicacao || p.texto);
  return { resposta: String(o.resposta ?? "").trim().slice(0, 3000), propostas };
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
