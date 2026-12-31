// Sala de Revisão: contexto de cada revisor, prompts, contagem automática de repetições,
// leitura da resposta (JSON) e ancoragem de cada comentário no trecho exato do texto.
import { chapterEdges, chapterScript, continuityFor, type ChapterEdges } from "./outlineJobs";
import { sql } from "../db/raw";
import { citedEntries, entityBrief, FULL_ENTRY_NOTE, ruleEntries, sceneGuides, triggeredEntries } from "./storyContext";
import { echoReport } from "./dialogue";

export const REVIEW_AGENTS = ["continuity", "world_rules", "dialogue", "prose", "structure", "grammar", "repetition", "critic"] as const;
export type ReviewAgent = (typeof REVIEW_AGENTS)[number];

// ───────────────────────── contexto ─────────────────────────

export interface ReviewContext {
  nodeId: string; title: string; kind: string; text: string; words: number;
  where: string;            // livro › capítulo, POV, lugar, quando, resumo
  previous: string;         // resumos do que veio antes (ordem do livro)
  next: string;             // resumo do que vem depois
  cited: string;            // fichas citadas no texto
  characters: string;       // só personagens citados (para o revisor de diálogo)
  rules: string;            // fichas de regras do mundo (magia, religião, conhecimento, espécies)
  script?: string;          // roteiro aprovado das cenas (quando o capítulo vem da Estrutura)
  guides?: string;          // instruções do autor para o tipo das cenas deste capítulo (ex.: luta)
  edges?: ChapterEdges;     // como acaba o capítulo anterior e como começa o seguinte (roteiro)
  prevEnd?: string;         // as últimas linhas do capítulo anterior, já escritas
  story?: string;           // continuidade registrada na Estrutura (estado, segredos, promessas, o que não revelar)
}

// limites (em caracteres) das fichas completas em cada pedido
export const ENTRY_MAX = 50000, RULES_MAX = 20000, CHARS_MAX = 30000;

/** Fichas que um revisor consulta para um texto: citadas (e de consulta), só personagens, e regras do mundo que ainda não entraram. */
export async function reviewEntryIds(projectId: string, text: string, cited: Awaited<ReturnType<typeof citedEntries>>) {
  const trig = await triggeredEntries(projectId, text);
  const chars = cited.filter((c) => c.entry.type === "character").map((c) => c.entry.id);
  const ids = [...new Set([...cited.slice(0, 25).map((c) => c.entry.id), ...trig])].slice(0, 30);
  const minor = new Set(chars.slice(8));   // personagem pouco citado vai resumido
  return {
    cited: { ids, full: new Set([...ids, ...chars].filter((id) => !minor.has(id) || trig.includes(id))) },
    chars: chars.slice(0, 15),
    rules: await ruleEntries(projectId, ids),
  };
}

export async function loadReviewContext(projectId: string, nodeId: string): Promise<ReviewContext> {
  const [n] = await sql`
    SELECT n.id, n.kind::text AS kind, n.title, n.summary, n.story_time, n.book_id, n.body_text, n.word_count,
           b.title AS book_title, pv.title AS pov_title, lc.title AS loc_title
    FROM manuscript_nodes n JOIN books b ON b.id = n.book_id
    LEFT JOIN entries pv ON pv.id = n.pov_entry_id LEFT JOIN entries lc ON lc.id = n.location_entry_id
    WHERE n.id = ${nodeId} AND n.project_id = ${projectId}`;
  if (!n) throw Object.assign(new Error("node_not_found"), { statusCode: 404 });

  // ordem de leitura do livro (partes → capítulos → cenas)
  const all = await sql`SELECT id, parent_id, position, kind::text AS kind, title, summary FROM manuscript_nodes WHERE book_id = ${n.book_id}`;
  const kids = new Map<string | null, typeof all>();
  for (const r of all) { const k = (r.parent_id as string | null) ?? null; if (!kids.has(k)) kids.set(k, [] as unknown as typeof all); kids.get(k)!.push(r); }
  const order: (typeof all)[number][] = [];
  const walk = (p: string | null) => { for (const r of [...(kids.get(p) ?? [])].sort((a, b) => a.position - b.position)) { order.push(r); walk(r.id as string); } };
  walk(null);
  const idx = order.findIndex((r) => r.id === nodeId);
  const before = order.slice(0, Math.max(0, idx)).filter((r) => r.kind !== "part" && r.summary);
  let previous = "";
  for (const r of before.reverse()) {               // do mais recente para trás, até o limite
    const line = `- ${r.title}: ${String(r.summary).trim()}`;
    if (previous.length + line.length > 7000) break;
    previous = line + (previous ? "\n" + previous : "");
  }
  const nx = order.slice(idx + 1).find((r) => r.kind !== "part" && r.summary);

  const text = String(n.body_text ?? "");
  const cited = await citedEntries(projectId, text);
  const pick = await reviewEntryIds(projectId, text, cited);

  const kindPt = n.kind === "scene" ? "cena" : "capítulo";
  const where = [
    `Livro: ${n.book_title} › ${kindPt} "${n.title}"`,
    n.pov_title && `Ponto de vista: ${n.pov_title}`,
    n.loc_title && `Onde: ${n.loc_title}`,
    n.story_time && `Quando: ${n.story_time}`,
    n.summary && `Resumo que o autor escreveu: ${String(n.summary).slice(0, 1500)}`,
  ].filter(Boolean).join("\n");

  // continuidade da Estrutura: número do capítulo (o do Roteiro, se este capítulo veio de lá; senão a posição no livro)
  const chapterNode = n.kind === "scene" ? order.find((r) => r.id === order[idx]?.parent_id) ?? null : order[idx];
  const [oc] = chapterNode ? await sql`SELECT id, number FROM outline_chapters WHERE node_id = ${chapterNode.id}` : [];
  const chapterNum = oc ? Number(oc.number) : Math.max(1, order.filter((r) => r.kind === "chapter").findIndex((r) => r.id === chapterNode?.id) + 1);
  const story = await continuityFor(projectId, chapterNum, (oc?.id as string) ?? null);

  return {
    story, script: await chapterScript((oc?.id as string) ?? null),
    guides: oc ? await sceneGuides(projectId, (await sql`SELECT number, brief->>'tipo_cena' AS tipo FROM outline_scenes WHERE chapter_id = ${oc.id} ORDER BY number`).map((s) => ({ n: Number(s.number), tipo: s.tipo as string | null }))) : "",
    edges: n.kind === "scene" ? undefined : await chapterEdges(projectId, (oc?.id as string) ?? null),
    nodeId, title: n.title, kind: kindPt, text, words: Number(n.word_count ?? 0), where,
    previous, next: nx ? `- ${nx.title}: ${String(nx.summary).trim().slice(0, 1200)}` : "",
    cited: await entityBrief(projectId, pick.cited.ids, ENTRY_MAX, pick.cited.full),
    characters: await entityBrief(projectId, pick.chars, CHARS_MAX, pick.cited.full),
    rules: await entityBrief(projectId, pick.rules.ids, RULES_MAX, pick.rules.full),
  };
}

// ───────────────────────── repetição (contagem automática) ─────────────────────────

const STOP = new Set((
  "a o as os um uma uns umas de do da dos das em no na nos nas num numa por pelo pela pelos pelas para pra com sem sob sobre " +
  "e ou mas que se não nao já ja só so mais menos muito muita muitos muitas pouco tão tao também tambem como quando onde " +
  "eu tu ele ela nós nos vós eles elas me te lhe lhes se mim ti si comigo contigo consigo meu minha meus minhas teu tua seu sua " +
  "seus suas nosso nossa dele dela deles delas este esta isto esse essa isso aquele aquela aquilo estes estas esses essas " +
  "aqueles aquelas ao aos à às era foi ser estar estava estavam está estão tinha tinham ter tem têm há havia fez faz " +
  "disse diz então entao ainda depois antes até ate cada todo toda todos todas outro outra outros outras mesmo mesma qual " +
  "quais quem lá la aqui ali agora sim nem porque pois enquanto apenas quase"
).split(/\s+/));

const CLICHES: [RegExp, string][] = [
  [/um arrepio (lhe )?(percorreu|subiu|desceu)/giu, "um arrepio percorreu…"],
  [/o peso d[aeo]s? /giu, "o peso de/da/do…"],
  [/soltou o ar que (nem )?(sabia|percebeu)/giu, "soltou o ar que nem sabia que prendia"],
  [/(respirou|inspirou) fundo/giu, "respirou fundo"],
  [/engoliu em seco/giu, "engoliu em seco"],
  [/o (seu )?cora[çc][ãa]o (martelava|disparou|batia forte|acelerou)/giu, "o coração martelava/disparou"],
  [/(o tempo|o mundo) (pareceu|parecia) parar/giu, "o tempo pareceu parar"],
  [/sil[êe]ncio (ensurdecedor|pesado|denso|espesso)/giu, "silêncio ensurdecedor/pesado"],
  [/cada fibra do (seu )?ser/giu, "cada fibra do seu ser"],
  [/uma onda de (al[íi]vio|medo|raiva|calor|tristeza|culpa)/giu, "uma onda de…"],
  [/(sorriso|sorrisinho) (brincou|dan[çc]ou|surgiu) n?os l[áa]bios/giu, "um sorriso brincou nos lábios"],
  [/(n[ãa]o pôde|n[ãa]o conseguiu) evitar/giu, "não pôde evitar"],
  [/algo (dentro dele|dentro dela|nele|nela) (se )?(quebrou|partiu|mudou)/giu, "algo dentro dele se quebrou"],
  [/por um (breve )?(momento|instante)/giu, "por um momento"],
  [/de repente/giu, "de repente"],
  [/como se (o mundo|tudo) (dependesse|fosse)/giu, "como se o mundo dependesse…"],
  [/olhos (se )?(estreitaram|semicerraram)/giu, "olhos se estreitaram"],
  [/mandíbula (se )?(contraiu|travou|cerrou)|maxilar (se )?(contraiu|travou)/giu, "mandíbula se contraiu"],
  [/n[ãa]o era (apenas|s[óo]) .{3,40}, era /giu, "não era apenas X, era Y"],
];

const words = (t: string) => t.toLocaleLowerCase("pt-BR").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];

export function repetitionReport(text: string): string {
  const ws = words(text);
  const total = ws.length || 1;
  const out: string[] = [`Total: ${ws.length} palavras.`];

  // palavras de conteúdo frequentes demais
  const freq = new Map<string, number>();
  for (const w of ws) if (w.length >= 4 && !STOP.has(w)) freq.set(w, (freq.get(w) ?? 0) + 1);
  const heavy = [...freq.entries()].filter(([, c]) => c >= 4 && (c / total) * 1000 >= 2.5).sort((a, b) => b[1] - a[1]).slice(0, 18);
  if (heavy.length) out.push("Palavras mais repetidas: " + heavy.map(([w, c]) => `${w} (${c}×)`).join(", "));

  // a mesma palavra muito perto (até 35 palavras de distância)
  const last = new Map<string, number>();
  const close: string[] = [];
  const raw = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
  const near = (i: number) => raw.slice(Math.max(0, i - 3), i + 4).join(" ");
  ws.forEach((w, i) => {
    if (w.length < 5 || STOP.has(w) || /^\p{Lu}/u.test(raw[i] ?? "")) return; // nomes próprios não contam
    const p = last.get(w);
    if (p !== undefined && i - p <= 35 && close.length < 30) {
      close.push(i - p <= 10 ? `"${w}" duas vezes em ${i - p} palavras: …${raw.slice(Math.max(0, p - 3), i + 4).join(" ")}…`
        : `"${w}" de novo após ${i - p} palavras: …${near(p)}… / …${near(i)}…`);
    }
    last.set(w, i);
  });
  if (close.length) out.push("Repetições próximas:\n" + close.map((c) => `- ${c}`).join("\n"));

  // sequências de 3 a 5 palavras repetidas
  const grams = new Map<string, number>();
  for (let n = 3; n <= 5; n++) for (let i = 0; i + n <= ws.length; i++) {
    const g = ws.slice(i, i + n);
    if (g.every((w) => STOP.has(w))) continue;
    const k = g.join(" ");
    grams.set(k, (grams.get(k) ?? 0) + 1);
  }
  const rep = [...grams.entries()].filter(([, c]) => c >= 3).sort((a, b) => b[1] * b[0].length - a[1] * a[0].length).slice(0, 12);
  if (rep.length) out.push("Expressões repetidas: " + rep.map(([g, c]) => `"${g}" (${c}×)`).join(", "));

  // começos de frase
  const sentences = text.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.replace(/^[\s—–\-"“'«]+/, "")).filter((s) => s.length > 3);
  const open = new Map<string, number>();
  for (const s of sentences) { const w = words(s)[0]; if (w) open.set(w, (open.get(w) ?? 0) + 1); }
  const opens = [...open.entries()].filter(([, c]) => c >= 4 && c / Math.max(1, sentences.length) >= 0.1).sort((a, b) => b[1] - a[1]).slice(0, 6);
  if (opens.length) out.push(`Começos de frase (de ${sentences.length} frases): ` + opens.map(([w, c]) => `"${w}…" ${c}×`).join(", "));

  // vícios comuns de texto de IA / clichês
  const tics: string[] = [];
  for (const [re, label] of CLICHES) { const m = text.match(re); if (m?.length) tics.push(`${label} (${m.length}×)`); }
  if (tics.length) out.push("Clichês / vícios de IA encontrados: " + tics.join(", "));

  return out.join("\n\n");
}

// ───────────────────────── prompts ─────────────────────────

const FORMAT = (max: number, suggestion: "sempre" | "opcional" | "raro") => `
Responda SOMENTE com JSON válido, sem Markdown e sem texto fora do JSON, neste formato:
{"comentarios":[{"trecho":"…","problema":"…","sugestao":"…","gravidade":"baixa|media|alta","tipo":"…"}]}
Regras:
- "trecho": cópia EXATA, caractere por caractere, de um pedaço do TEXTO A REVISAR (de 3 a 30 palavras, dentro de UM parágrafo). Não corrija, não resuma, não use reticências para pular partes.
- "problema": 1 a 3 frases, em português do Brasil, diretas e específicas.
- "sugestao": ${suggestion === "sempre"
    ? "OBRIGATÓRIA: o trecho já corrigido, pronto para substituir o original."
    : suggestion === "opcional"
      ? "só quando for uma reescrita do PRÓPRIO trecho que possa substituí-lo direto no texto; senão \"\"."
      : "quase sempre \"\"; só preencha se uma troca curta do próprio trecho resolver."}
- "gravidade": "alta" = quebra a história ou é erro claro; "media" = incomoda o leitor; "baixa" = refinamento.
- No máximo ${max} comentários, os mais importantes primeiro. Não elogie. Não repita o mesmo problema em vários comentários: escolha a ocorrência mais clara e diga no problema que se repete.
- Se não houver nada relevante, devolva {"comentarios":[]}.`;

const ROLE: Record<ReviewAgent, { intro: string; max: number; sug: "sempre" | "opcional" | "raro" }> = {
  continuity: { max: 15, sug: "raro", intro:
    "Você é o revisor de CONTINUIDADE de um romance. Compare o texto com as fichas do mundo e com o que já aconteceu na história. " +
    "Aponte só contradições concretas: personagem morto, preso ou ausente que aparece; idade, aparência, cicatrizes, títulos e nomes trocados; " +
    "quem sabe o quê (alguém sabe algo que não poderia saber); lugares, distâncias e tempo de viagem; linha do tempo e dia/noite; objetos com a pessoa errada; " +
    "ferimentos que somem; e contradições dentro do próprio texto. Em \"problema\", diga com o que contradiz (nome da ficha ou do capítulo anterior). Não comente estilo." },
  world_rules: { max: 12, sug: "raro", intro:
    "Você é o revisor das REGRAS DO MUNDO de um romance de ficção. Use as fichas de magia, religião, conhecimento, espécies e facções. " +
    "Aponte quando o texto viola um custo, limite ou regra definida; quando uma hierarquia, costume ou lei é ignorada; quando surge uma capacidade nova que " +
    "conflita com o que foi estabelecido ou que resolve o problema fácil demais (deus ex machina); quando uma regra é usada e o CUSTO ou os sinais descritos na ficha não aparecem, ou passa do LIMITE, ou faz algo que a ficha diz que ela NUNCA permite; e ANACRONISMOS: palavras, objetos, medidas, tecnologias e expressões que não existem na época e na cultura deste mundo (ex.: \"carro\" num mundo de carroças, \"minuto\" onde não há relógios), dizendo qual termo do mundo usar. Não comente estilo nem gramática." },
  dialogue: { max: 15, sug: "opcional", intro:
    "Você é o revisor de DIÁLOGOS de um romance em português do Brasil. Avalie: a voz de cada personagem é coerente com a ficha e diferente das outras? " +
    "As falas soam naturais em voz alta? Há exposição forçada (\"como você sabe…\"), personagens explicando o que o outro já sabe, discursos longos demais, " +
    "tags de fala cheias de advérbios ou verbos rebuscados no lugar de \"disse\", formatação do travessão (—) fora do padrão brasileiro. Na sugestão, reescreva a fala. " +
    "Dê atenção especial às trocas espelhadas (resposta que só confirma, repete ou completa a fala anterior): use \"tipo\": \"troca espelhada\" para elas, " +
    "cite a resposta no trecho e reescreva a interação na sugestão — mas não comente quando a repetição ou a resposta curta for voz intencional do personagem." },
  prose: { max: 15, sug: "opcional", intro:
    "Você é o revisor de PROSA E ESTILO de um romance em português do Brasil. Aponte: ritmo travado ou monótono (frases todas do mesmo tamanho), " +
    "clichês, excesso de adjetivos e advérbios, contar em vez de mostrar em momentos que pedem cena, quebra de ponto de vista (pensamentos de quem não é o narrador), " +
    "troca de tempo verbal, frases confusas ou ambíguas, imagens que não fazem sentido e vícios típicos de texto gerado por IA (frases de efeito no fim de parágrafo, tríades de adjetivos, metáforas genéricas). Siga o Guia de Estilo do autor." },
  structure: { max: 8, sug: "raro", intro:
    "Você é o revisor de ESTRUTURA E RITMO de um romance. Avalie o texto como um todo: as cenas têm objetivo, conflito e virada? A tensão cresce? " +
    "Há trechos que arrastam, despejo de informação, repetição de batidas já vistas, começo lento, final sem gancho, cenas que não mudam nada? " +
    "Comente poucas coisas e importantes. Use como \"trecho\" a frase onde o problema começa." },
  grammar: { max: 30, sug: "sempre", intro:
    "Você é o revisor de GRAMÁTICA de um romance em português do Brasil (norma culta, Acordo Ortográfico vigente). Aponte erros de ortografia, acentuação, " +
    "concordância, regência, crase, colocação pronominal gritante e pontuação (inclusive vírgulas que mudam o sentido e o uso do travessão em diálogos). " +
    "NÃO aponte escolhas de estilo nem a fala coloquial intencional de personagens. Um comentário por erro; o \"trecho\" deve ser curto (só o necessário para achar o erro)." },
  critic: { max: 12, sug: "raro", intro:
    "Você é um LEITOR EXPERIENTE do gênero deste livro (veja o Guia de Estilo do autor: gênero, público, tom). Leia como leitor, não como editor, e diga com franqueza: " +
    "onde cansou (\"tipo\": \"cansou\"), onde ficou confuso (\"confuso\"), onde foi clichê (\"clichê\"), onde faltou emoção (\"faltou emoção\"). Cite o trecho exato em cada um. " +
    "No fim, um comentário SEM trecho com \"tipo\": \"veredito\" e \"gravidade\": \"baixa\": o melhor momento do capítulo e se você leria o próximo, e por quê. Não reescreva o texto (\"sugestao\" vazia), não corrija gramática." },
  repetition: { max: 20, sug: "opcional", intro:
    "Você é o revisor de REPETIÇÃO de um romance. Um programa já contou as repetições do texto (lista abaixo). Sua tarefa é julgar quais incomodam de verdade " +
    "o leitor e quais são aceitáveis (nomes próprios, palavras sem sinônimo bom, repetição intencional de efeito). Para cada repetição que vale corrigir, " +
    "aponte uma ocorrência no texto e sugira a troca. Considere também tiques e clichês listados." },
};

/** O que cada revisor confere no roteiro aprovado. O leitor crítico fica de fora de propósito: ele lê sem saber o que vem. */
const SCRIPT_CHECK: Partial<Record<ReviewAgent, string>> = {
  continuity: "Confira se o texto respeita o roteiro: quem está em cena, onde, quando, o que cada um sabe, as pistas a plantar e o que NÃO pode ser revelado. Aponte o que falta, o que contradiz e o que foi entregue cedo demais. Não cobre detalhe por detalhe: o texto pode ter mais vida do que o roteiro.",
  world_rules: "Use o roteiro para saber que regras do mundo estão em jogo em cada cena.",
  dialogue: "Confira se o que precisava ser dito foi dito, no tom das falas-modelo e do estado emocional de cada um (\"quer\", \"emoção\", \"esconde\"). As falas podem ser diferentes das do roteiro. Aponte fala alegre, espirituosa ou calma demais para o que está acontecendo.",
  prose: "Use o roteiro para julgar se o TOM e o ritmo servem à cena, e se o texto explica em voz alta o que o roteiro marca como subtexto ou contexto.",
  structure: "Confira cena por cena: o objetivo e o obstáculo aparecem? A VIRADA acontece de verdade? O resultado e o gancho são os do roteiro? O TOM combina com a situação (medo, violência, luto, alívio)? Diga qual cena falhou e o que faltou. Tom errado ou virada ausente tem gravidade alta.",
};

const EDGE_CHECK = "Confira a passagem entre os capítulos. Abertura: o primeiro parágrafo diz com quem estamos, onde e quanto tempo passou? Se a história volta no tempo ou corre junto com o capítulo anterior, isso fica claro logo no começo? " +
  "O capítulo abre com fala (não pode)? Continua a cena anterior como se não houvesse corte? Fecho: acaba no gancho do roteiro, dentro da cena, sem frase bonita, moral ou resumo? O fim combina com o começo do próximo, sem repetir nem adiantar? " +
  "Leitor perdido no tempo ou no lugar e abertura com fala têm gravidade alta.";

/** O texto começa com uma fala (travessão ou aspas)? */
export const opensWithSpeech = (text: string) => /^\s*(?:[—–-]\s*\S|["“«])/u.test(text);

export function buildPrompt(agent: ReviewAgent, ctx: ReviewContext, author: string) {
  const r = ROLE[agent];
  const system = [r.intro, FORMAT(r.max, r.sug), author].filter(Boolean).join("\n\n");
  const blocks: (string | false)[] = [`## Onde estamos\n${ctx.where}`];
  const script = !!ctx.script && SCRIPT_CHECK[agent];
  if (script) blocks.push(`## Roteiro aprovado das cenas\n${script}\n\n${ctx.script}`);
  if (ctx.guides && (agent === "prose" || agent === "structure")) blocks.push(`## Instruções do autor para tipos de cena\nNas cenas indicadas, confira se o texto segue estas instruções (registro certo para o momento, trocas permitidas, detalhe obrigatório, vetos). Diga qual foi descumprida.\n\n${ctx.guides}`);
  if (agent === "continuity") blocks.push(ctx.previous && `## O que aconteceu antes (resumos)\n${ctx.previous}`, ctx.cited && `## Fichas do mundo citadas\n${FULL_ENTRY_NOTE}\n\n${ctx.cited}`, ctx.rules && `## Regras do mundo\n${ctx.rules}`,
    !!ctx.story && `## Continuidade registrada na Estrutura\n${ctx.story}`);
  if (agent === "world_rules") blocks.push(ctx.rules && `## Regras do mundo\n${ctx.rules}`, ctx.cited && `## Fichas citadas\n${FULL_ENTRY_NOTE}\n\n${ctx.cited}`,
    !!ctx.story && `## Continuidade registrada na Estrutura\n${ctx.story}`);
  if (agent === "dialogue") blocks.push(ctx.characters && `## Personagens citados\n${FULL_ENTRY_NOTE}\n\n${ctx.characters}`, `## Ecos detectados automaticamente\n${echoReport(ctx.text)}`);
  if (agent === "critic") blocks.push(ctx.previous && `## O que aconteceu antes (resumos)\n${ctx.previous.slice(-3000)}`);
  if (agent === "structure" && ctx.kind === "capítulo") blocks.push(`## Abertura e fecho do capítulo\n${EDGE_CHECK}`,
    !!ctx.edges?.start && `### Quando este capítulo começa\n${ctx.edges.start}`, !!ctx.edges?.prev && `### Como acaba o capítulo anterior, no roteiro\n${ctx.edges.prev}`,
    !!ctx.prevEnd && `### Últimas linhas do capítulo anterior\n…${ctx.prevEnd}`, !!ctx.edges?.next && `### Como começa o próximo capítulo, no roteiro\n${ctx.edges.next}`);
  if (agent === "structure") blocks.push(ctx.previous && `## O que aconteceu antes (resumos)\n${ctx.previous}`, ctx.next && `## O que vem depois\n${ctx.next}`);
  if (agent === "repetition") blocks.push(`## Contagem automática\n${repetitionReport(ctx.text)}`);
  blocks.push(`## TEXTO A REVISAR (${ctx.kind} "${ctx.title}")\n${ctx.text}`);
  return { system, user: blocks.filter(Boolean).join("\n\n"), max: r.max };
}

/** Estimativa grosseira de tokens de entrada/saída (pt-BR ≈ 3,6 caracteres por token). */
export function estimateTokens(agent: ReviewAgent, ctx: ReviewContext, author: string) {
  const p = buildPrompt(agent, ctx, author);
  const tin = Math.ceil((p.system.length + p.user.length) / 3.6);
  const tout = agent === "grammar" ? 3000 : agent === "structure" ? 1200 : 2000;
  return { tin, tout };
}

// ───────────────────────── resposta → comentários ─────────────────────────

export interface RawComment { trecho?: string; problema?: string; sugestao?: string; gravidade?: string; tipo?: string; }

export function parseComments(raw: string): RawComment[] {
  let t = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  try {
    const j = JSON.parse(t) as { comentarios?: RawComment[]; comments?: RawComment[] } | RawComment[];
    const list = Array.isArray(j) ? j : j.comentarios ?? j.comments ?? [];
    return list.filter((c) => c && typeof c === "object" && (c.problema ?? "").trim());
  } catch {
    // última tentativa: lista solta
    const s = raw.indexOf("["), e = raw.lastIndexOf("]");
    if (s >= 0 && e > s) { try { const l = JSON.parse(raw.slice(s, e + 1)); if (Array.isArray(l)) return l; } catch { /* nada */ } }
    throw new Error("resposta da IA não veio em JSON");
  }
}

const CANON: Record<string, string> = { "“": '"', "”": '"', "„": '"', "«": '"', "»": '"', "‘": "'", "’": "'", "‚": "'", "–": "—", "‒": "—", "―": "—", "\u00a0": " " };

/** Texto normalizado (aspas, travessões, espaços, maiúsculas) com o mapa de volta para o índice original. */
export function normMap(s: string) {
  let out = ""; const map: number[] = []; let sp = false;
  for (let i = 0; i < s.length; i++) {
    let c = CANON[s[i]] ?? s[i];
    if (/\s/.test(c)) { if (sp) continue; c = " "; sp = true; } else sp = false;
    const l = c.toLocaleLowerCase("pt-BR");
    out += l.length === 1 ? l : c; map.push(i);
  }
  return { out, map };
}

/** Acha o trecho no texto (tolerante a aspas/travessões/espaços) e devolve a cópia exata do original e a posição. */
export function anchorQuote(text: string, norm: { out: string; map: number[] }, quote: string): { quote: string; position: number } | null {
  const clean = quote.replace(/^[\s"“”'‘’«»….]+|[\s"“”'‘’«»…]+$/g, "").replace(/\.{3}$/, "").trim();
  if (clean.length < 3) return null;
  const tries = [clean];
  const parts = clean.split(/\s*(?:\.\.\.|…)\s*/).filter((p) => p.length >= 12).sort((x, y) => y.length - x.length);
  tries.push(...parts);
  if (clean.length > 50) tries.push(clean.slice(0, 50));
  for (const t of tries) {
    const q = normMap(t).out.trim();
    if (q.length < 3) continue;
    const i = norm.out.indexOf(q);
    if (i < 0) continue;
    const start = norm.map[i];
    const end = norm.map[i + q.length - 1] + 1;
    return { quote: text.slice(start, end), position: start };
  }
  return null;
}

export const SEVERITY = (g?: string) => {
  const s = (g ?? "").toLowerCase();
  return s.startsWith("a") ? "alta" : s.startsWith("b") ? "baixa" : "media";
};
