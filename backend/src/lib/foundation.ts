// Fundação do livro: prompts do Entrevistador (opções, aprofundamento, nomes), do Arquiteto (fichas de cada etapa),
// do Planejador do esqueleto e do Consultor, mais a checagem de nomes parecidos.
import type { AgentConfig } from "./agentRunner";
import { authorBlock } from "./agentRunner";
import { STAGE_TITLES, type FQuestion, type Structure } from "./foundationCatalog";

export interface FAnswer { stage: string; qkey: string; question: string; choice: string | null; status: string; }

/** Tudo o que já foi decidido, por etapa — o "contexto" que acompanha cada pedido. */
export function digest(answers: FAnswer[], opts: { only?: string[]; max?: number } = {}) {
  const seed = answers.find((a) => a.stage === "semente" && a.qkey === "ideia")?.choice;
  const byStage = new Map<string, FAnswer[]>();
  for (const a of answers) {
    if (a.status !== "answered" || !a.choice?.trim()) continue;
    if (opts.only && !opts.only.includes(a.stage)) continue;
    if (!byStage.has(a.stage)) byStage.set(a.stage, []);
    byStage.get(a.stage)!.push(a);
  }
  const out: string[] = [];
  if (seed) out.push(`IDEIA DO AUTOR (ponto de partida; nunca contrarie):\n${seed.trim()}`);
  for (const [stage, list] of byStage) {
    out.push(`## ${STAGE_TITLES[stage] ?? stage}\n` + list.filter((a) => !(a.stage === "semente" && a.qkey === "ideia"))
      .map((a) => `- ${a.question} → ${a.choice!.trim()}`).join("\n"));
  }
  const text = out.join("\n\n");
  const max = opts.max ?? 24000;
  return text.length > max ? text.slice(0, max) + "\n…" : text;
}

const JSON_ONLY = "Responda SOMENTE com JSON válido, sem Markdown e sem texto fora do JSON.";

export function optionsMessages(cfg: AgentConfig, dg: string, stageTitle: string, q: FQuestion & { why?: string },
  mode: { exclude?: string[]; mix?: [string, string]; surprise?: boolean; linguistics?: string }) {
  const names = q.type === "names";
  const system = [
    "Você conduz a entrevista de criação de um livro de ficção em português do Brasil, ajudando o autor a decidir cada elemento.",
    names
      ? "Para a pergunta de NOME, ofereça 5 nomes que sigam as regras de nomenclatura e a sonoridade definidas (se houver), soem diferentes entre si e diferentes dos nomes já usados. Cada opção: \"Nome — uma frase sobre a origem/sonoridade\"."
      : "Ofereça 5 opções para a pergunta. Elas devem ser: concretas e específicas a ESTE livro (nada genérico), coerentes com tudo o que já foi decidido, e bem diferentes entre si — " +
        "uma mais segura, uma ousada, uma que subverte o esperado e duas em direções próprias. Cada opção tem 1 a 2 frases. Evite clichês do gênero, a menos que com um giro.",
    mode.surprise ? "O autor pediu SURPRESA: as 5 opções devem ser inesperadas, mas ainda coerentes com o livro." : "",
    "Depois, indique a RECOMENDADA: a opção que combina mais com o que já foi decidido (tom, tema, personagens, regras do mundo, nomenclatura) e que deixa a história mais forte. " +
      "Explique em 1 frase o que ela reforça, citando a decisão anterior com que ela conversa. Se quase nada foi decidido ainda, recomende pela ideia central e pelo gênero.",
    `${JSON_ONLY} Formato: {"options":["…","…","…","…","…"],"recomendada":<número de 1 a 5>,"motivo":"…"}`,
    authorBlock({ ...cfg, dialogueRule: false }),
  ].filter(Boolean).join("\n\n");
  const user = [
    `## O que já foi decidido\n${dg || "(nada ainda)"}`,
    mode.linguistics && names ? `## Regras de nomenclatura\n${mode.linguistics}` : "",
    `## Etapa: ${stageTitle}`,
    `## Pergunta\n${q.q}${q.why ? `\n(Por que importa: ${q.why})` : ""}`,
    mode.mix ? `## O autor quer MISTURAR estas duas opções numa só, em 5 combinações diferentes:\n1) ${mode.mix[0]}\n2) ${mode.mix[1]}` : "",
    mode.exclude?.length ? `## Opções já mostradas que o autor NÃO quis (traga ideias realmente diferentes, não variações):\n- ${mode.exclude.join("\n- ")}` : "",
  ].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

/** Comentário do editor sobre a resposta que o autor escreveu (sem trocar a ideia dele). */
export function commentMessages(cfg: AgentConfig, dg: string, stageTitle: string, q: FQuestion & { why?: string }, draft: string) {
  const system = [
    "Você é o editor de desenvolvimento que acompanha a entrevista de criação de um livro de ficção em português do Brasil. " +
      "O autor escreveu uma resposta. Comente EM CIMA dela, respeitando a ideia dele (a decisão é do autor): o que funciona; onde ela conflita com algo já decidido (cite a decisão); " +
      "risco de clichê, de poder conveniente ou de enredo fácil; e o que falta para ela render cenas. Seja direto e específico a este livro, sem elogios vazios.",
    "Depois ofereça UMA versão melhorada que mantenha a ideia e as palavras-chave do autor, só mais concreta, mais coerente e mais ligada ao resto do livro. " +
      "Se a resposta já estiver ótima, diga isso e deixe versao_sugerida vazia.",
    "Seja enxuto: no máximo 3 alertas de 1 frase cada; a versão sugerida com no máximo 150 palavras.",
    `${JSON_ONLY} Formato: {"combina":"alta|media|baixa","comentario":"2 a 4 frases","alertas":["conflito ou risco, citando o que já foi decidido"],"versao_sugerida":"…"}`,
    authorBlock({ ...cfg, dialogueRule: false }),
  ].join("\n\n");
  const user = [
    `## O que já foi decidido\n${dg || "(nada ainda)"}`,
    `## Etapa: ${stageTitle}`,
    `## Pergunta\n${q.q}${q.why ? `\n(Por que importa: ${q.why})` : ""}`,
    `## Resposta do autor\n${draft}`,
  ].join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

export function followupMessages(cfg: AgentConfig, dg: string, stageTitle: string, asked: string[], n: number) {
  const system = [
    `Você conduz a entrevista de criação de um livro. Proponha até ${n} perguntas de APROFUNDAMENTO para a etapa "${stageTitle}", ` +
    "baseadas nas respostas que o autor já deu: puxe consequências, contradições, lacunas e oportunidades (ex.: se a magia custa memórias, perguntar o que o protagonista já esqueceu). " +
    "Não repita perguntas já feitas. Cada pergunta deve ser respondível com uma escolha concreta.",
    `${JSON_ONLY} Formato: {"perguntas":[{"pergunta":"…","por_que":"uma frase"}]}`,
  ].join("\n\n");
  const user = `## O que já foi decidido\n${dg}\n\n## Perguntas já feitas nesta etapa\n- ${asked.join("\n- ") || "(nenhuma)"}`;
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

export function recommendMessages(cfg: AgentConfig, dg: string, structures: Structure[]) {
  const system = [
    "Você é um editor de desenvolvimento. Recomende UMA estrutura narrativa para este livro, entre as disponíveis, com base no gênero, no tom, no tamanho e no tipo de história.",
    `${JSON_ONLY} Formato: {"estrutura":"<chave>","motivo":"2 frases"}`,
  ].join("\n\n");
  const user = `## Livro\n${dg}\n\n## Estruturas disponíveis\n${structures.map((s) => `- ${s.key}: ${s.name} — ${s.summary} Boa para: ${s.bestFor}`).join("\n")}`;
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

// ── Arquiteto: o que cada etapa vira ──
const FICHA = `{"tipo":"character|location|region|faction|item|magic_system|species|creature|deity|religion|event|lore|language","titulo":"…","resumo":"2 a 4 frases","detalhes":{"campo":"valor"},"apelidos":["…"]}`;
const BUILD: Record<string, string> = {
  premissa: `Monte (1) o Guia de Estilo do livro, em tópicos curtos e acionáveis para escritores e revisores (gênero, público, tom, narrador, tempo verbal, estilo de prosa, limites, tipo de final, temas), e (2) a ficha "Premissa e tema".
Formato: {"guia_estilo":"- …\\n- …","fichas":[${FICHA}]}  (a ficha de premissa usa tipo "lore", título "Premissa e tema", resumo = a logline, detalhes com genero, publico, tom, tema, promessa, situacao, incidente, objetivo, obstaculo, em_jogo, final)`,
  mundo: `Transforme as respostas em fichas da bíblia do mundo: uma ficha "lore" com a visão geral do mundo; fichas para cada lugar importante (location/region), facção (faction), sistema de magia ou tecnologia extraordinária (magic_system, com fonte, custo, limite, quem usa nos detalhes), religião (religion), evento histórico marcante (event), perigos/criaturas (creature) e leis/tabus (lore) — só o que as respostas sustentam. Ligue as fichas entre si.
Formato: {"fichas":[${FICHA}],"relacoes":[{"de":"título","para":"título","tipo":"aliado_de|inimigo_de|governa|pertence_a|contem"}]}`,
  linguistica: `Monte (1) as regras de nomenclatura, fala e linguagem narrativa em tópicos curtos e acionáveis, que irão para o Guia de Estilo e serão seguidas por todos os escritores e revisores. Cubra, quando houver resposta: sonoridade; estrutura de nomes de pessoas e famílias; epítetos; títulos das pessoas com poder e como se dirigir a cada uma; tratamento formal e informal; saudações; como se formam nomes de cidades, regiões, lugares e instituições (com exemplos); o nome do poder/magia, de quem o usa e do que faz; COMO A MAGIA APARECE NO TEXTO (o que se vê, ouve e sente, tom da descrição, o que nunca fazer); língua antiga; juramentos e expressões de fé; gírias e xingamentos; registro por grupo; vocabulário do narrador; como apresentar termos inventados; medidas e calendário; palavras proibidas/anacronismos. (2) fichas "language" para cada idioma (e para a língua antiga, se houver); (3) uma ficha "lore" chamada "Glossário" com os termos do mundo nos detalhes (termo: significado); (4) se houver títulos de poder, uma ficha "lore" chamada "Títulos e tratamentos" (título: quem usa e como se dirigir).
Formato: {"guia_nomes":"- …\\n- …","fichas":[${FICHA}]}`,
  personagens: `Monte uma ficha "character" para cada personagem do elenco, com resumo e detalhes: papel, desejo, necessidade, ferida, mentira, segredo, forca, falha, arco, voz, aparencia (só o que foi respondido). Use o nome escolhido como título. Ligue os personagens entre si e com fichas do mundo já citadas.
Formato: {"fichas":[${FICHA}],"relacoes":[{"de":"título","para":"título","tipo":"aliado_de|inimigo_de|pai_de|mae_de|casado_com|governa|pertence_a"}]}`,
  storyline: `Escreva a storyline do livro: a trama do começo ao fim em 3 a 5 parágrafos, seguindo a estrutura escolhida e as respostas de cada momento, incluindo subtramas, reviravolta e clímax. Depois, um resumo de 1 a 2 frases para cada momento da estrutura.
Formato: {"storyline":"…","momentos":[{"chave":"<chave do momento>","resumo":"…"}],"fichas":[{"tipo":"lore","titulo":"Storyline","resumo":"a trama em 2 frases","detalhes":{}}]}`,
};
BUILD.semente = BUILD.premissa;

export function buildMessages(cfg: AgentConfig, stage: string, dg: string) {
  const system = [
    "Você é o ARQUITETO da bíblia de um livro de ficção em português do Brasil. Transforme as respostas da entrevista em material de referência que escritores e revisores vão consultar.",
    "Regras: use SOMENTE o que o autor decidiu (pode organizar, nomear seções e deixar coerente, mas não invente fatos novos importantes); textos objetivos, sem floreio; títulos de fichas = nomes próprios quando existirem.",
    BUILD[stage] ?? BUILD.mundo, JSON_ONLY,
  ].join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: `## Respostas da entrevista\n${dg}` }];
}

export function outlineMessages(cfg: AgentConfig, dg: string, structure: Structure | undefined, storyline: string, chapters: number) {
  const system = [
    "Você é o PLANEJADOR do esqueleto de um romance. Distribua a história em capítulos, seguindo a estrutura escolhida, a storyline e os arcos dos personagens.",
    `Regras: exatamente ${chapters} capítulos; cada momento da estrutura cai em pelo menos um capítulo, na proporção certa do livro; cada capítulo precisa mudar algo (objetivo → virada); alterne ritmo e pontos de vista com intenção; as subtramas aparecem e se resolvem; o tema aparece no clímax.`,
    `${JSON_ONLY} Formato: {"capitulos":[{"numero":1,"titulo":"…","resumo":"3 a 5 frases do que acontece","pov":"nome do personagem","momento":"<nome do momento da estrutura>","objetivo":"o que o personagem do ponto de vista quer no capítulo","virada":"o que muda no fim"}]}`,
    authorBlock({ ...cfg, dialogueRule: false }),
  ].filter(Boolean).join("\n\n");
  const user = [
    `## Fundação do livro\n${dg}`,
    structure ? `## Estrutura: ${structure.name}\n${structure.beats.map((b) => `- ${b.name} (~${Math.round(b.pct * 100)}%): ${b.desc}`).join("\n")}` : "",
    storyline ? `## Storyline\n${storyline}` : "",
  ].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

export function consultantMessages(cfg: AgentConfig, dg: string, outline: string) {
  const system = [
    "Você é um CONSULTOR editorial experiente. Antes de o autor começar a escrever, procure problemas na fundação do livro: protagonista passivo ou sem desejo claro; antagonista sem motivação crível; " +
    "magia ou tecnologia que resolve problemas fácil demais; regras do mundo contraditórias; tema que não aparece no clímax; subtramas soltas; ritmo desequilibrado no esqueleto; " +
    "pontos de vista mal distribuídos; nomes parecidos demais; promessas do começo sem pagamento no fim; clichês sem giro. Seja específico e útil; não elogie.",
    `${JSON_ONLY} Formato: {"pendencias":[{"etapa":"semente|premissa|mundo|linguistica|personagens|storyline|esqueleto","gravidade":"alta|media|baixa","problema":"…","sugestao":"…"}]} (no máximo 15, mais graves primeiro)`,
  ].join("\n\n");
  const user = `## Fundação\n${dg}${outline ? `\n\n## Esqueleto de capítulos\n${outline}` : ""}`;
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

export function namesMessages(cfg: AgentConfig, rules: string, kind: string, count: number, taken: string[], culture?: string) {
  const system = [
    `Você é o LINGUISTA de um mundo de ficção. Crie ${count} nomes de ${kind}${culture ? ` da cultura/idioma "${culture}"` : ""} que sigam rigorosamente as regras de nomenclatura e a sonoridade abaixo, ` +
    "soem bem em português, sejam fáceis de ler e NÃO se pareçam com os nomes já usados (nem no começo, nem no som).",
    `${JSON_ONLY} Formato: {"nomes":[{"nome":"…","nota":"origem ou significado em poucas palavras"}]}`,
  ].join("\n\n");
  const user = `## Regras de nomenclatura e linguística\n${rules || "(ainda não definidas: use a sonoridade sugerida pelo livro)"}\n\n## Nomes já usados\n${taken.join(", ") || "(nenhum)"}`;
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

// ── nomes parecidos ──
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]/g, "");
function lev(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** Pares de nomes fáceis de confundir: quase iguais, ou mesmo começo e mesmo tamanho. */
export function nameClashes(names: string[]) {
  const uniq = [...new Map(names.map((n) => [fold(n.split(/\s+/)[0]), n.split(/\s+/)[0]])).values()].filter((n) => fold(n).length >= 3);
  const out: { a: string; b: string; motivo: string }[] = [];
  for (let i = 0; i < uniq.length; i++) for (let j = i + 1; j < uniq.length; j++) {
    const x = fold(uniq[i]), y = fold(uniq[j]);
    const dist = lev(x, y);
    if (dist <= (Math.max(x.length, y.length) <= 5 ? 1 : 2)) out.push({ a: uniq[i], b: uniq[j], motivo: "quase iguais" });
    else if (x.slice(0, 3) === y.slice(0, 3) && Math.abs(x.length - y.length) <= 1) out.push({ a: uniq[i], b: uniq[j], motivo: "mesmo começo e tamanho" });
    else if (x.length >= 4 && x.slice(-3) === y.slice(-3) && x[0] === y[0]) out.push({ a: uniq[i], b: uniq[j], motivo: "mesma inicial e mesma terminação" });
  }
  return out;
}
