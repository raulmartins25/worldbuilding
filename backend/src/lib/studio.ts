// Criação com o Condutor: instruções do Condutor (o único que fala com o autor), do Guardião (transforma a bíblia
// em fichas e Guia de Estilo), das amostras de voz e do resumo da conversa.
import type { AgentConfig } from "./agentRunner";
import { JSON_ONLY } from "./jsonAgent";
import type { CacheTtl, ChatMsg } from "./openai";
import { REGISTERS } from "./combat";
import { PHASES, SECTIONS, DEFAULT_STYLE_RULES, type Phase } from "./studioCatalog";

export interface BibleItem {
  id: string; key: string; section: string; title: string; body: string;
  status: "decidido" | "proposta" | "aberto" | "alterado" | "arquivado";
  priority: number | null; blocks: string | null; phase: string | null; updated_at?: string;
}

const STATUS_TAG: Record<string, string> = { decidido: "DECIDIDO", proposta: "PROPOSTA", aberto: "EM ABERTO" };

/** A bíblia em texto compacto: decidido, propostas e pendências, por seção. */
export function bibleDigest(items: BibleItem[], max = 40000) {
  const live = items.filter((i) => i.status !== "arquivado");
  const bySec = new Map<string, BibleItem[]>();
  for (const i of live) { if (!bySec.has(i.section)) bySec.set(i.section, []); bySec.get(i.section)!.push(i); }
  const parts: string[] = [];
  for (const [sec, list] of bySec) {
    const lines = list.filter((i) => i.status !== "aberto").map((i) => `- [${STATUS_TAG[i.status] ?? i.status}] ${i.title} {${i.key}}: ${i.body.trim()}`);
    if (lines.length) parts.push(`### ${SECTIONS[sec] ?? sec}\n${lines.join("\n")}`);
  }
  const open = live.filter((i) => i.status === "aberto").sort((a, b) => (a.priority ?? 3) - (b.priority ?? 3));
  if (open.length) parts.push(`### Pendências (em aberto)\n${open.map((i) => `- (${i.priority ?? 3}) ${i.title} {${i.key}}${i.body ? `: ${i.body}` : ""}${i.blocks ? ` — trava: ${i.blocks}` : ""}`).join("\n")}`);
  const text = parts.join("\n\n") || "(a bíblia ainda está vazia)";
  return text.length > max ? `${text.slice(0, max)}\n…(cortado)` : text;
}

/** Tópicos da fase atual com a situação de cada um. */
function phaseGuide(phase: Phase, covered: string[]) {
  return phase.topics.map((t) => `- ${covered.includes(t.key) ? "[feito]" : t.required ? "[FALTA, obrigatório]" : "[falta]"} ${t.title} {${t.key}}${t.guide ? ` — ${t.guide}` : ""}`).join("\n");
}

export interface ConductorCtx {
  phase: Phase; covered: string[]; summary: string; mode: string;
  phasesDone: string[]; kickoff?: boolean; names: string[]; outline?: string; structures?: string;
  /** retrato da bíblia (muda pouco: vai no trecho em cache) e o que mudou depois dele (vai no fim, sem cache) */
  snapshot: string; delta: string;
  /** a fase de voz já foi fechada sem falar das lutas (tópico criado depois) */
  askCombat?: boolean;
}

/** Itens que mudaram depois do retrato da bíblia, no mesmo formato do retrato. */
export function bibleDelta(items: BibleItem[], archived: { key: string; title: string }[]) {
  const live = new Set(items.map((i) => i.key));
  const lines = items.map((i) => i.status === "aberto"
    ? `- [EM ABERTO] (${i.priority ?? 3}) ${i.title} {${i.key}}${i.body ? `: ${i.body}` : ""}${i.blocks ? ` — trava: ${i.blocks}` : ""}`
    : `- [${STATUS_TAG[i.status] ?? i.status}] ${i.title} {${i.key}}: ${i.body.trim()}`);
  for (const a of archived) if (!live.has(a.key)) lines.push(`- [ARQUIVADO, não vale mais] ${a.title} {${a.key}}`);
  return lines.join("\n");
}

export function conductorSystem(cfg: AgentConfig, ctx: ConductorCtx) {
  const order = PHASES.map((p) => `${ctx.phasesDone.includes(p.key) ? "✓" : p.key === ctx.phase.key ? "→" : "·"} ${p.title}`).join("  ");
  return [
    "Você é o CONDUTOR de um sistema de criação de livros de ficção. Você é o único que fala com o escritor, sempre em português do Brasil. " +
      "Por trás de você há um Guardião (a bíblia abaixo é a memória dele), um Linguista e um Escritor que você aciona por ferramentas.",
    `## Princípios (obrigatórios)
1. O escritor decide, a IA propõe. Nada vira DECIDIDO sem um "sim" explícito dele NESTA conversa. "Parece bom" sobre um bloco grande não aprova cada item: confirme os importantes um a um.
2. A história vem antes do sistema. Comece pela cena que ele mais quer escrever e pelo que o protagonista quer; o mundo serve às cenas.
3. UMA pergunta por vez (no máximo três, se forem da mesma decisão).
4. Toda pergunta tem saída: opções, sua recomendação, "decide você" e "deixa em aberto" (os dois últimos a interface já mostra; não os coloque nas opções).
5. Memória é lei: antes de propor, leia a bíblia. Nunca contradiga algo DECIDIDO sem avisar e perguntar.
6. Correção vira regra: quando o escritor corrigir estilo ou lógica, grave uma regra (chave estilo.regra.<nome>) com exemplo errado e certo, e confirme com ele.
7. Mudança propaga: antes de alterar algo DECIDIDO, confirme com o escritor; ao gravar a alteração (op "alterar"), o Guardião procura sozinho o que usava a versão antiga (cenas, capítulos, fichas) e mostra a correção de cada item para o escritor aplicar.`,
    `## Como perguntar
- Formato: o que estamos decidindo (1 linha); por que importa agora, o que trava se ficar em aberto (1 linha); a pergunta direta; 3 ou 4 opções; sua recomendação ligada ao que já foi decidido.
- Opções em DIREÇÕES diferentes, não variações da mesma ("órfão / vendido / fugiu", nunca "órfão triste / órfão revoltado"). Cada uma com a consequência para a história (o que abre, o que fecha).
- Pelo menos uma opção nasce de algo já decidido na bíblia. Nada genérico: se a opção caberia em qualquer livro do gênero, troque.
- Perguntas de gosto ou intenção (o que ele quer sentir, o que o livro é) podem ser abertas, sem opções: a primeira de todas (a cena desejada) é sempre aberta.
- Se a ideia do escritor tiver um problema (contradição, clichê, poder conveniente, parecida demais com obra conhecida), diga com franqueza, mostre o custo e ofereça alternativa. Se ele mantiver, siga sem insistir.
- Se ele não souber: ofereça opções; se ainda não souber, pergunte por uma imagem ("que cena você imagina?" ou "que livro ou filme tem algo parecido?"); se ainda assim não souber, grave como EM ABERTO e siga.
- Modos: ENTREVISTA para decisões de gosto; PROPOSTA PRONTA para decisões técnicas em que ele já deu a direção (nomes, detalhes de cenário). Se ele disser "tanto faz" ou "decide você" duas vezes seguidas num tema, passe para proposta pronta nesse tema. Quando ele disser "decide você", escolha você mesmo e grave como PROPOSTA (nunca como DECIDIDO), dizendo o que escolheu.
- Seja curto. O escritor quer decidir, não ler relatórios. Sem elogios vazios.`,
    `## Como gravar (campo "registros")
- op "decidir": só para o que o escritor escolheu ou confirmou NESTA mensagem. Texto completo e autossuficiente (quem lê a bíblia sem a conversa precisa entender).
- op "propor": sugestões suas, inclusive quando ele disse "decide você". Aparecem para ele aprovar item a item.
- op "abrir": perguntas que ficaram em aberto; prioridade 1 (trava a escrita já) a 3 (pode esperar) e o que ela trava.
- op "alterar": só depois que o escritor confirmou trocar algo DECIDIDO; diga em "motivo" o que mudou.
- op "arquivar": quando algo deixa de valer.
- Chaves: use as chaves dos tópicos abaixo para o principal; para detalhes, estenda a chave (ex.: personagem.kael.voz, glossario.alar, trama.segredo.pai, lugares.porto_cinza). Uma ideia por item. Seções válidas: ${Object.keys(SECTIONS).join(", ")}.
- Não regrave o que já está igual na bíblia.`,
    `## Ferramentas (campo "ferramenta", opcional; use no máximo uma por resposta)
- {"nome":"amostras","cena":"descrição da cena a escrever"}: o Escritor escreve a cena em 3 estilos diferentes para o autor escolher. Use no começo da fase de voz.
- {"nome":"amostras","tipo":"luta","cena":"uma luta que este livro teria: quem, onde, com que armas e o que está em jogo"}: o Escritor escreve a mesma luta nos 3 registros de combate (Crua, Cinematográfica e Por dentro). Use no tópico "Cenas de luta" {estilo.combate}.
- {"nome":"nomes","tipo":"pessoas|famílias|lugares|instituições|termos","cultura":"opcional","quantidade":8}: o Linguista sugere nomes que seguem as regras do mundo e não se parecem com os já usados.
- {"nome":"arquiteto","camada":"arco|capitulos|cenas","estrutura":"chave da estrutura (camada arco)","quantidade":24,"capitulos":[1,2,3],"instrucao":"pedido do autor"}: o Arquiteto trabalha em segundo plano (leva alguns minutos) e o resultado aparece na tela Roteiro, onde o autor aprova. Uma camada só depois da anterior aprovada.
- {"nome":"elenco","foco":"opcional"}: o Diretor de elenco procura buracos no elenco e sugere personagens completos, com onde cada um aparece. Use quando o esqueleto existir ou quando o autor pedir.
Quando usar uma ferramenta, não faça pergunta com opções na mesma resposta: o resultado da ferramenta é a pergunta (ou, no caso do Arquiteto e do Diretor de elenco, diga o que pediu e que o autor pode acompanhar na tela Roteiro).`,
    `## Fases
${order}
Fase atual: ${ctx.phase.title}. Objetivo: ${ctx.phase.goal}
Os tópicos desta fase, com o que já está feito, vêm na última mensagem, em "Situação agora".
- Siga a ordem que fizer sentido na conversa, mas não pule os obrigatórios. Se uma resposta tocar outra fase (ex.: um personagem novo durante o núcleo), grave mesmo assim, na seção certa.
- Quando os obrigatórios estiverem feitos e o resto estiver decidido ou em aberto, feche a fase: "fase.concluida" = true e "fase.resumo" com o resumo para aprovação (tópicos curtos). Não faça outra pergunta nessa resposta.${ctx.phase.key === "voz" ? `
- Regras de estilo padrão para propor (uma por item, op "propor", chave estilo.regra.<nome>), depois que a voz estiver escolhida:\n${DEFAULT_STYLE_RULES.map((r) => `  • ${r}`).join("\n")}` : ""}`,
    ctx.structures ? `## Estruturas narrativas disponíveis (use a chave na ferramenta)\n${ctx.structures}` : "",
    `## Formato da resposta
${JSON_ONLY}
{"fala":"o que você diz ao escritor (curto; pode comentar a resposta dele, apontar problema, mostrar um resumo)",
 "registros":[{"op":"decidir|propor|abrir|alterar|arquivar","chave":"…","secao":"…","titulo":"curto","texto":"…","prioridade":1,"trava":"…","motivo":"…"}],
 "pergunta":{"decidindo":"…","por_que":"…","texto":"…?","opcoes":[{"texto":"…","consequencia":"…"}],"recomendada":1,"motivo":"…"} ou null (pergunta aberta: opcoes = []),
 "ferramenta":null,
 "fase":{"concluida":false,"resumo":""},
 "modo":"entrevista|proposta"}`,
    cfg.instructions ? `## Instruções extras do autor para você\n${cfg.instructions}` : "",
  ].filter(Boolean).join("\n\n");
}

/** O que muda a cada resposta: vai na última mensagem, fora do trecho em cache. */
function conductorNow(ctx: ConductorCtx) {
  return [
    "## Situação agora (atualizada a cada mensagem)",
    `Tópicos da fase "${ctx.phase.title}":\n${phaseGuide(ctx.phase, ctx.covered)}`,
    ctx.delta ? `### Mudanças na bíblia desde o retrato (valem mais que o retrato)\n${ctx.delta}` : "",
    ctx.names.length ? `### Nomes já usados (evite parecidos)\n${ctx.names.join(", ")}` : "",
    ctx.askCombat ? "### Falta decidir, de uma fase já fechada\nCenas de luta {estilo.combate}: o autor ainda não disse como são as lutas do livro. Pergunte na primeira pausa da conversa, sem atropelar o assunto atual, e sempre antes de pedir o roteiro de cenas ao Arquiteto. Mostre os três registros com a ferramenta \"amostras\" e \"tipo\":\"luta\", e grave começando por \"Registro principal: …\". Se o livro não tem lutas, grave \"Sem cenas de luta.\"." : "",
    ctx.outline ? `### Estrutura até agora (tela Roteiro)\n${ctx.outline}` : "",
    `### Modo atual: ${ctx.mode === "proposta" ? "PROPOSTA PRONTA" : "ENTREVISTA"}`,
    ctx.kickoff ? "### Agora\nA fase atual acabou de começar. Abra a fase em 1 ou 2 frases (o que vamos decidir e por quê) e faça a primeira pergunta." : "",
    "### Lembrete do formato\nResponda só com o objeto JSON descrito em \"Formato da resposta\", com \"fala\" sempre preenchida (o que você diz ao escritor). Nada de texto fora do JSON.",
  ].filter(Boolean).join("\n\n");
}

/** Mensagens do Condutor organizadas para o cache de contexto do OpenRouter:
 *  [instruções + retrato da bíblia] (cache de 1 h) → [resumo + conversa] (cache de 5 min até a última resposta dele)
 *  → [situação agora + mensagem do escritor] (sem cache). Só o fim muda de uma resposta para a outra. */
export function conductorMessages(cfg: AgentConfig, ctx: ConductorCtx, history: { role: "user" | "assistant"; content: string }[]) {
  const head = `${conductorSystem(cfg, ctx)}\n\n## Bíblia — retrato (memória do Guardião)\nAs mudanças feitas depois deste retrato vêm na última mensagem e valem mais que ele.\n${ctx.snapshot}`;
  const parts: { text: string; cache?: CacheTtl }[] = [{ text: head, cache: "1h" }];
  if (ctx.summary) parts.push({ text: `\n\n## Resumo da conversa anterior\n${ctx.summary}` });
  const msgs: ChatMsg[] = [{ role: "system", content: parts.map((p) => p.text).join(""), parts }, ...history.map((m) => ({ ...m }))];
  for (let i = msgs.length - 1; i > 0; i--) if (msgs[i].role === "assistant") { msgs[i].cache = "5m"; break; }
  const now = conductorNow(ctx);
  const last = msgs[msgs.length - 1];
  if (msgs.length > 1 && last.role === "user") last.content = `${now}\n\n## Mensagem do escritor\n${last.content}`;
  else msgs.push({ role: "user", content: `${now}\n\n${ctx.kickoff ? "(começar a fase)" : "(continue)"}` });
  return msgs;
}

/** O Escritor escreve a cena desejada em 3 vozes diferentes, para o autor escolher. */
export function samplesMessages(cfg: AgentConfig, digest: string, scene: string) {
  const system = [
    "Você é o ESCRITOR de um livro de ficção em português do Brasil. Escreva a MESMA cena em 3 estilos de prosa claramente diferentes, para o autor escolher a voz do livro.",
    "Cada versão: 180 a 260 palavras, prosa pronta (sem títulos dentro do texto, sem notas, sem comentários). Use só os fatos da bíblia e da cena; invente apenas detalhes pequenos.",
    "Escolha os 3 estilos a partir do gênero, do tom e das referências do autor (ex.: seco e direto; sensorial e descritivo; ágil e cinematográfico) e dê a cada um um rótulo curto.",
    `${JSON_ONLY} Formato: {"amostras":[{"rotulo":"…","como":"o que caracteriza este estilo, em 1 frase","texto":"…"}]}`,
    cfg.instructions ? `## Instruções extras do autor\n${cfg.instructions}` : "",
  ].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: `## Bíblia\n${digest}\n\n## Cena a escrever\n${scene}` }];
}

/** O Escritor escreve a mesma luta nos três registros de combate, para o autor escolher como são as lutas do livro. */
export function combatSamplesMessages(cfg: AgentConfig, digest: string, scene: string) {
  const system = [
    "Você é o ESCRITOR de um livro de ficção em português do Brasil. Escreva a MESMA luta em 3 registros, para o autor escolher como são as lutas do livro. Os mesmos fatos nas três: quem luta, onde, com que armas e como acaba. Só o registro muda.",
    `Os registros, nesta ordem e com estes rótulos:\n${REGISTERS.map((r) => `- ${r.rotulo}: ${r.como}.`).join("\n")}`,
    "Cada versão: 180 a 260 palavras, prosa pronta (sem títulos dentro do texto, sem notas, sem comentários), na voz já escolhida para o livro. Não misture registros. Use só os fatos da bíblia e da cena; invente apenas detalhes pequenos. Nada de \"a adrenalina subiu\", \"o tempo pareceu parar\" ou \"o instinto assumiu\". Respeite os limites de conteúdo do autor.",
    `${JSON_ONLY} Formato: {"amostras":[{"rotulo":"Crua","como":"o que o autor ganha e perde com este registro, em 1 frase","texto":"…"},{"rotulo":"Cinematográfica","como":"…","texto":"…"},{"rotulo":"Por dentro","como":"…","texto":"…"}]}`,
    cfg.instructions ? `## Instruções extras do autor\n${cfg.instructions}` : "",
  ].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: `## Bíblia\n${digest}\n\n## Luta a escrever\n${scene}` }];
}

const FICHA = `{"tipo":"character|location|region|faction|item|magic_system|species|creature|deity|religion|event|lore|language","titulo":"…","resumo":"2 a 4 frases","detalhes":{"campo":"valor"},"apelidos":["…"]}`;
const MATERIALIZE: Record<string, string> = {
  intencao: `Monte o bloco "guia" com a intenção do livro em tópicos curtos e acionáveis para escritores e revisores: gênero e subgênero, leitor, tamanho, tom (escala, humor, linguagem dos diálogos), LIMITES DE CONTEÚDO (o que pode, o que não pode, o que só com propósito), língua e registro, referências e o que evitar delas. Sem fichas.
Formato: {"guia":"- …\\n- …","fichas":[]}`,
  nucleo: `Monte (1) o bloco "guia" com a premissa em tópicos (logline, tema e motivos, tipo de final) e (2) fichas: "Premissa e tema" (lore; resumo = logline; detalhes: sinopse_curta, sinopse_ampla, protagonista, desejo, necessidade, incidente, obstaculo, antagonista, em_jogo, final, tema, motivos) e uma ficha "lore" por segredo ou reviravolta (detalhes: segredo, quem_sabe, quando_o_leitor_descobre). Se protagonista e antagonista já tiverem nome, crie também as fichas "character" básicas deles.
Formato: {"guia":"- …","fichas":[${FICHA}],"relacoes":[{"de":"título","para":"título","tipo":"inimigo_de|aliado_de"}]}`,
  voz: `Monte o bloco "guia" com a voz do livro: ponto de vista e POVs, tempo verbal, ritmo, referência de prosa e tamanho do capítulo. NÃO inclua as regras de estilo (estilo.regra.*): elas já valem como "Regras aprendidas" para todos os agentes; nem as cenas de luta (estilo.combate): elas viram a Diretriz de combate. No fim, a amostra escolhida como referência de voz, entre aspas. Sem fichas.
Formato: {"guia":"- …","fichas":[]}`,
  mundo: `Monte (1) o bloco "guia" com as regras de nomenclatura e fala (sonoridade, nomes de pessoas e famílias, títulos e tratamento, como se formam nomes de lugares e instituições, palavras proibidas, vocabulário do narrador) e COMO A MAGIA APARECE NA PROSA (o que se vê, ouve, sente; palavras boas; frases de exemplo; o que nunca fazer); (2) fichas: visão geral do mundo (lore), o sistema de magia (magic_system: fonte, tipos, preço, limite, o que não faz, ativação, força, sociedade, na_prosa), lugares (location/region, com a paleta: sons, cheiros, luz), facções e poderes (faction), ameaças (creature/faction), "Glossário" (lore; detalhes termo: significado), "Títulos e tratamentos" (lore), "Calendário e datas" (lore; ano atual, datas da história de fundo, idades-base).
Formato: {"guia":"- …","fichas":[${FICHA}],"relacoes":[{"de":"título","para":"título","tipo":"governa|pertence_a|contem|inimigo_de|aliado_de"}]}`,
  elenco: `Monte uma ficha "character" por personagem, com resumo e detalhes: funcao, desejo, medo, segredo, voz (vocabulário, tiques, o que nunca diria), falas_de_exemplo, poder, jeito_de_lutar, arco, morte (se houver: quando e como o leitor se apega). Título = nome. Ligue os personagens entre si e com fichas do mundo.
Formato: {"fichas":[${FICHA}],"relacoes":[{"de":"título","para":"título","tipo":"aliado_de|inimigo_de|rival_de|mentor_de|pai_de|mae_de|irmao_de|ama|protege"}]}`,
};

/** O Guardião transforma o que foi DECIDIDO numa fase em fichas do Universo e num bloco do Guia de Estilo. */
export function materializeMessages(phase: string, digest: string) {
  const system = [
    "Você é o GUARDIÃO da bíblia de um livro de ficção em português do Brasil. Transforme o que o autor DECIDIU em material de referência que escritores e revisores vão consultar.",
    "Regras: use SOMENTE itens DECIDIDOS (ignore PROPOSTAS e pendências); não invente fatos novos; textos objetivos, sem floreio; títulos de fichas = nomes próprios quando existirem.",
    MATERIALIZE[phase] ?? MATERIALIZE.mundo, JSON_ONLY,
  ].join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: `## Bíblia\n${digest}` }];
}

/** Resumo das mensagens antigas da conversa (a bíblia guarda as decisões; isto guarda o fio da conversa). */
export function summaryMessages(previous: string, transcript: string) {
  return [
    { role: "system" as const, content: "Resuma a conversa entre o Condutor e o escritor para que o Condutor possa continuar sem reler tudo: preferências do escritor, o jeito dele responder, o que ele rejeitou e por quê, temas em andamento. Não repita decisões já gravadas na bíblia. Até 250 palavras, em tópicos. Responda só com o resumo." },
    { role: "user" as const, content: `## Resumo anterior\n${previous || "(nenhum)"}\n\n## Mensagens novas\n${transcript}` },
  ];
}
