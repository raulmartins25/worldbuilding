// Diálogos sem eco: a regra que entra nos prompts de quem escreve/edita/revisa diálogo
// e um detector automático de trocas espelhadas (resposta que só confirma, repete ou completa a fala anterior).

/** Agentes que recebem a regra quando ela está ligada no mundo. */
export const DIALOGUE_RULE_AGENTS = new Set(["selection", "writer", "chief_editor", "dialogue"]);

export const DIALOGUE_RULE = `DIÁLOGOS SEM ECO
Evite trocas em que a resposta só confirma, repete, reformula ou completa a fala anterior ("— Você sabe o que isso significa? / — Sei."), e conversas montadas como perguntas e respostas perfeitamente encaixadas.

Cada fala deve nascer do que o personagem está pensando, percebendo, querendo ou evitando dizer, e não da obrigação de responder. Personagens podem não responder, continuar o que estavam fazendo, ignorar, mudar o foco, contestar a premissa ou acrescentar algo que ninguém perguntou. A continuidade é de pensamento, não só de gramática.

Evite em especial: confirmações de uma palavra usadas por conveniência; pergunta seguida de resposta óbvia; repetir palavras ou a estrutura da fala anterior; pares equilibrados demais; frases de efeito que os dois parecem saber que são de efeito; trocas que fecham limpas demais.

Não é proibição absoluta: resposta curta ou repetição continuam valendo quando vêm do personagem (alguém seco, alguém que insiste, a tensão do momento), e não da conveniência. Não compense com falas longas, rebuscadas ou cheias de interrupções.

Ao revisar, leia as falas em sequência: se uma resposta existe só para completar a anterior, reescreva a interação, preservando os fatos, a voz de cada personagem e o ritmo.`;

const STOP = new Set(("a o as os um uma de do da dos das em no na nos nas por pelo pela para pra com sem e ou mas que se não já só " +
  "eu tu ele ela nós eles elas me te lhe você vocês isso isto esse essa aquilo é era foi tá tô").split(/\s+/));

const CONFIRM = new Set(("sim não nao sei claro exato exatamente isso é foi tá certo ok óbvio obvio nunca sempre talvez também " +
  "pensei quero posso vou tenho estou sou fiz vi sabia lembro entendi").split(/\s+/));
const words = (s: string) => s.toLocaleLowerCase("pt-BR").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
const isDialogue = (line: string) => /^[—–]\s*\S/.test(line) || /^-\s+\S/.test(line);

/** Separa fala e narração numa linha de diálogo: "— A Anfitriã — repetiu. — Ela existe?" */
export function splitLine(line: string) {
  const t = line.trim().replace(/^[—–-]\s*/, "");
  const parts = t.split(/\s[—–]\s?/);
  const speech = parts.filter((_, i) => i % 2 === 0).join(" ").trim();
  const narration = parts.filter((_, i) => i % 2 === 1).join(" ").trim();
  return { speech, narration };
}

export interface Echo { before: string; reply: string; reasons: string[]; position: number; }

export function detectEchoes(text: string, max = 40): { echoes: Echo[]; dialogueLines: number } {
  const lines: { text: string; pos: number }[] = [];
  let off = 0;
  for (const raw of text.split("\n")) { const t = raw.trim(); if (t) lines.push({ text: t, pos: off + raw.indexOf(t) }); off += raw.length + 1; }
  const echoes: Echo[] = [];
  let prev: { text: string; idx: number } | null = null;
  let dialogueLines = 0;
  lines.forEach((l, idx) => {
    if (!isDialogue(l.text)) return;
    dialogueLines++;
    // pares de falas seguidas (aceita uma linha de narração no meio)
    if (prev && idx - prev.idx <= 2) {
      const a = splitLine(prev.text), b = splitLine(l.text);
      const wa = words(a.speech), wb = words(b.speech);
      const reasons: string[] = [];
      if (wb.length && /\?\s*$/.test(a.speech) && wb.length <= 3 && !/\?\s*$/.test(b.speech)) {
        // só é "confirmação" se confirma/nega ou devolve a palavra da pergunta — resposta com informação nova não conta
        const confirms = CONFIRM.has(wb.join(" ")) || (CONFIRM.has(wb[0] ?? "") && wb.length <= 2);
        const content = wb.filter((w) => w.length >= 3 && !STOP.has(w));
        const echoesQ = content.length > 0 && content.every((w) => wa.some((q) => q.length >= 3 && q.slice(0, 4) === w.slice(0, 4)));
        if (confirms || echoesQ) reasons.push("confirmação curta");
      }
      const contentB = wb.filter((w) => w.length >= 3 && !STOP.has(w));
      const setA = new Set(wa);
      const shared = contentB.filter((w) => setA.has(w));
      let consecutive = false;
      for (let i = 0; i + 1 < wb.length; i++) {
        const pair = `${wb[i]} ${wb[i + 1]}`;
        if (` ${wa.join(" ")} `.includes(` ${pair} `) && !(STOP.has(wb[i]) && STOP.has(wb[i + 1]))) { consecutive = true; break; }
      }
      if (contentB.length && (consecutive || (wb.length <= 6 && shared.length / contentB.length >= 0.6))) reasons.push("repete a fala anterior");
      if (/\b(repetiu|repete|ecoou)\b/i.test(b.narration)) reasons.push("\"repetiu\"");
      if (reasons.length && echoes.length < max) echoes.push({ before: prev.text.slice(0, 220), reply: l.text.slice(0, 220), reasons, position: l.pos });
    }
    prev = { text: l.text, idx };
  });
  return { echoes, dialogueLines };
}

/** Bloco para o revisor de Diálogo: o que o programa achou, para a IA julgar caso a caso. */
export function echoReport(text: string) {
  const { echoes, dialogueLines } = detectEchoes(text);
  if (!echoes.length) return `Nenhuma troca espelhada óbvia em ${dialogueLines} falas.`;
  return [
    `Em ${dialogueLines} falas, o programa marcou ${echoes.length} trocas possivelmente espelhadas. ` +
    `Julgue uma a uma: comente as que são vício (use "tipo": "troca espelhada" e reescreva a interação na sugestão); ` +
    `ignore as que são voz intencional do personagem (alguém seco, alguém que insiste, a tensão da cena).`,
    ...echoes.map((e) => `- [${e.reasons.join(", ")}] ${e.before}  →  ${e.reply}`),
  ].join("\n");
}
