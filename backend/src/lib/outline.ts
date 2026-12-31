// Estrutura e roteiro: instruções do Arquiteto (arco → capítulos → cenas com roteiro completo) e do Diretor de elenco,
// o formato do roteiro de cena e o texto que o Escritor recebe para cada cena.
import type { AgentConfig } from "./agentRunner";
import { JSON_ONLY } from "./jsonAgent";
import type { Structure } from "./structures";

export interface Present { nome: string; fisico?: string; emocional?: string; sabe?: string; nao_sabe?: string; quer?: string; esconde?: string; itens?: string; }
export interface Saida { nome: string; onde?: string; fisico?: string; emocional?: string; itens?: string; sabe?: string; }
export interface Objeto { objeto: string; com?: string; onde?: string; }
export interface Batida { acao: string; subtexto?: string; sentidos?: string; }
export type Desfecho = "" | "sim" | "sim_mas" | "nao" | "nao_e";
export const DESFECHOS: Record<Exclude<Desfecho, "">, string> = {
  sim: "Sim (consegue o que queria)", sim_mas: "Sim, mas… (consegue, com um custo ou complicação)",
  nao: "Não (falha)", nao_e: "Não, e… (falha e ainda piora)",
};
export interface SceneBrief {
  titulo?: string; tipo_cena?: string; registro_luta?: string; contexto?: string; falas_modelo?: string[]; pov?: string; local?: string; quando?: string; hora?: string; clima?: string; sentidos?: string; tempo_desde_anterior?: string;
  presentes?: Present[];
  objetivo?: string; obstaculo?: string; em_jogo?: string; virada?: string; desfecho?: Desfecho; resultado?: string; saida?: string; gancho?: string;
  valor?: string; valor_inicio?: string; valor_fim?: string;
  batidas?: Batida[];
  momento?: string; subtrama?: string; tema?: string; pistas?: string[]; pagamentos?: string[]; revela?: string; nao_revelar?: string;
  regras_mundo?: string; termos?: string; tratamento?: string;
  palavras?: number; ritmo?: string; proporcao?: string; estilo?: string; limites?: string;
  ajustes?: string[];
  estados_saida?: Saida[]; objetos?: Objeto[];
}
export interface Check { gravidade: "alta" | "media" | "baixa"; texto: string; capitulo?: number | null; }

const S = (v: unknown, max = 2000) => (v == null ? "" : String(v).trim().slice(0, max));
const LIST = (v: unknown, max = 12, len = 1200) => (Array.isArray(v) ? v.map((x) => S(x, len)).filter(Boolean).slice(0, max) : []);
/** Batidas: aceita o formato antigo (lista de frases) e o novo ({acao, subtexto, sentidos}). */
export function normBeats(v: unknown, max = 15): Batida[] {
  if (!Array.isArray(v)) return [];
  return v.map((x: any) => (typeof x === "string" ? { acao: S(x, 2000) } : x && typeof x === "object"
    ? { acao: S(x.acao ?? x.texto ?? x.batida, 2000), subtexto: S(x.subtexto, 1000), sentidos: S(x.sentidos, 400) } : { acao: "" }))
    .filter((b) => b.acao).slice(0, max)
    .map((b) => Object.fromEntries(Object.entries(b).filter(([, val]) => val)) as unknown as Batida);
}
/** Uma batida em uma linha, para o plano do capítulo. */
export function beatLine(b: Batida) {
  return [b.acao, b.subtexto && `subtexto: ${b.subtexto}`, b.sentidos && `sentidos: ${b.sentidos}`].filter(Boolean).join(" — ");
}
const DESF = (v: unknown): Desfecho => (["sim", "sim_mas", "nao", "nao_e"].includes(String(v)) ? (String(v) as Desfecho) : "");

export function normalizeBrief(b: any): SceneBrief {
  if (!b || typeof b !== "object") return {};
  const presentes = (Array.isArray(b.presentes) ? b.presentes : []).filter((p: any) => p?.nome).slice(0, 14).map((p: any) => ({
    nome: S(p.nome, 120), fisico: S(p.fisico, 400), emocional: S(p.emocional, 400), sabe: S(p.sabe, 600), nao_sabe: S(p.nao_sabe, 600),
    quer: S(p.quer, 400), esconde: S(p.esconde, 400), itens: S(p.itens, 300),
  }));
  return {
    titulo: S(b.titulo, 160), tipo_cena: S(b.tipo_cena, 120), registro_luta: S(b.registro_luta, 800), contexto: S(b.contexto, 4000), falas_modelo: LIST(b.falas_modelo, 40), pov: S(b.pov, 120), local: S(b.local, 400), quando: S(b.quando, 300),
    hora: S(b.hora, 120), clima: S(b.clima, 300), sentidos: S(b.sentidos, 800), tempo_desde_anterior: S(b.tempo_desde_anterior, 600),
    presentes,
    objetivo: S(b.objetivo), obstaculo: S(b.obstaculo), em_jogo: S(b.em_jogo), virada: S(b.virada), desfecho: DESF(b.desfecho), resultado: S(b.resultado), saida: S(b.saida), gancho: S(b.gancho),
    valor: S(b.valor, 160), valor_inicio: S(b.valor_inicio, 300), valor_fim: S(b.valor_fim, 300),
    batidas: normBeats(b.batidas, 15),
    momento: S(b.momento, 200), subtrama: S(b.subtrama, 400), tema: S(b.tema, 400), pistas: LIST(b.pistas), pagamentos: LIST(b.pagamentos),
    revela: S(b.revela), nao_revelar: S(b.nao_revelar),
    regras_mundo: S(b.regras_mundo), termos: S(b.termos, 1200), tratamento: S(b.tratamento, 1200),
    palavras: Math.max(150, Math.min(6000, Math.round(Number(b.palavras) || 900))), ritmo: S(b.ritmo, 300), proporcao: S(b.proporcao, 300),
    estilo: S(b.estilo, 1500), limites: S(b.limites, 800), ajustes: LIST(b.ajustes, 20),
    estados_saida: (Array.isArray(b.estados_saida) ? b.estados_saida : []).filter((x: any) => x?.nome).slice(0, 14).map((x: any) => ({
      nome: S(x.nome, 120), onde: S(x.onde, 300), fisico: S(x.fisico, 400), emocional: S(x.emocional, 400), itens: S(x.itens, 300), sabe: S(x.sabe, 600),
    })),
    objetos: (Array.isArray(b.objetos) ? b.objetos : []).filter((x: any) => x?.objeto).slice(0, 20).map((x: any) => ({ objeto: S(x.objeto, 120), com: S(x.com, 120), onde: S(x.onde, 300) })),
  };
}

/** O roteiro de uma cena como texto para o Escritor (e para os outros agentes). */
export function sceneBriefText(b: SceneBrief) {
  const L: string[] = [];
  const add = (label: string, v?: string) => { if (v && v.trim()) L.push(`${label}: ${v.trim()}`); };
  const list = (label: string, v?: string[]) => { if (v?.length) L.push(`${label}:\n${v.map((x) => `- ${x}`).join("\n")}`); };
  if (b.contexto?.trim()) L.push("### Contexto (só para quem escreve: explica a cena, não vai para o texto)", b.contexto.trim());
  L.push("### Onde e quando");
  add("Ponto de vista", b.pov); add("Local", b.local); add("Quando", b.quando); add("Hora do dia", b.hora); add("Clima e luz", b.clima);
  add("Paleta de sentidos (o que se ouve, cheira, toca, prova)", b.sentidos); add("Tempo desde a cena anterior", b.tempo_desde_anterior);
  if (b.presentes?.length) {
    L.push("### Quem está em cena e como chega");
    for (const p of b.presentes) {
      const parts = [p.fisico && `corpo: ${p.fisico}`, p.emocional && `emoção: ${p.emocional}`, p.quer && `quer: ${p.quer}`, p.esconde && `esconde: ${p.esconde}`,
        p.sabe && `sabe: ${p.sabe}`, p.nao_sabe && `NÃO sabe: ${p.nao_sabe}`, p.itens && `com ele/ela: ${p.itens}`].filter(Boolean);
      L.push(`- ${p.nome}${parts.length ? ` — ${parts.join("; ")}` : ""}`);
    }
  }
  L.push("### Dramaturgia");
  add("Objetivo do ponto de vista", b.objetivo); add("Obstáculo", b.obstaculo); add("O que está em jogo", b.em_jogo); add("Virada", b.virada);
  if (b.desfecho) add("Tipo de desfecho", DESFECHOS[b.desfecho]);
  add("Resultado", b.resultado);
  if (b.valor || b.valor_inicio || b.valor_fim) add("Valor que muda", `${b.valor || "?"}: ${b.valor_inicio || "?"} → ${b.valor_fim || "?"} (a cena precisa entregar essa mudança)`);
  add("Como cada um sai", b.saida); add("Gancho", b.gancho);
  if (b.batidas?.length) L.push("Batidas, em ordem (o subtexto é o que fica por baixo: NÃO diga, deixe o leitor sentir):\n" + b.batidas.map((x) => `- ${beatLine(x)}`).join("\n"));
  if (b.falas_modelo?.length) L.push("### Falas-modelo (o autor já aprovou o tom e o que precisa ser dito; podem ser adaptadas ao que acontece em volta, e a cena tem mais do que elas)", ...b.falas_modelo.map((x) => `- ${x}`));
  L.push("### Função na trama");
  add("Momento da estrutura", b.momento); add("Subtrama", b.subtrama); add("Tema", b.tema); list("Pistas a plantar", b.pistas); list("Promessas a pagar", b.pagamentos);
  add("O leitor descobre", b.revela); add("NÃO pode ser revelado ainda", b.nao_revelar);
  L.push("### Regras do mundo nesta cena");
  add("Regras (magia: custo, limite, como aparece na prosa)", b.regras_mundo); add("Termos do glossário", b.termos); add("Títulos e tratamento entre os presentes", b.tratamento);
  L.push("### Forma");
  add("Tipo de cena", b.tipo_cena); add("Registro desta cena (já escolhido, conforme a diretriz do tipo: siga este)", b.registro_luta);
  add("Tamanho", b.palavras ? `cerca de ${b.palavras} palavras` : ""); add("Ritmo", b.ritmo); add("Proporção", b.proporcao); add("Regras de estilo que mais pesam aqui", b.estilo); add("Limites de conteúdo", b.limites);
  list("Ajustes marcados pelo autor ou pelo elenco", b.ajustes);
  if (b.estados_saida?.length || b.objetos?.length) {
    L.push("### Como cada um sai da cena (termine a cena com eles exatamente assim)");
    for (const x of b.estados_saida ?? []) {
      const parts = [x.onde && `onde: ${x.onde}`, x.fisico && `corpo: ${x.fisico}`, x.emocional && `emoção: ${x.emocional}`, x.itens && `com ele/ela: ${x.itens}`, x.sabe && `agora sabe: ${x.sabe}`].filter(Boolean);
      L.push(`- ${x.nome}${parts.length ? ` — ${parts.join("; ")}` : ""}`);
    }
    for (const o of b.objetos ?? []) L.push(`- objeto ${o.objeto}: ${[o.com && `com ${o.com}`, o.onde && `em ${o.onde}`].filter(Boolean).join(", ") || "?"}`);
  }
  return L.filter((l, i) => !(l.startsWith("###") && (L[i + 1] === undefined || L[i + 1].startsWith("###")))).join("\n");
}

export type Zoom = "" | "panoramico" | "equilibrado" | "close";
export const ZOOMS: Record<Exclude<Zoom, "">, string> = {
  panoramico: "panorâmico: resume tempo, cobre muito chão, pouca cena em tempo real",
  equilibrado: "equilibrado: mistura cena e resumo",
  close: "close: quase tempo real, muito detalhe de gesto, sentido e pensamento",
};
export const TEMPS = ["", "calmaria", "morna", "tensa", "quente", "clímax"];
export const normZoom = (v: unknown): Zoom => (["panoramico", "equilibrado", "close"].includes(String(v)) ? (String(v) as Zoom) : "");
export const normTension = (v: unknown): number | null => { const n = Math.round(Number(v)); return n >= 1 && n <= 5 ? n : null; };
/** Tamanho, zoom e temperatura de um capítulo, em uma linha (vazio se nada foi definido). */
export function chapterFormText(c: { target_words?: unknown; zoom?: unknown; tension?: unknown }) {
  const z = normZoom(c.zoom), t = normTension(c.tension), w = Number(c.target_words) || 0;
  return [w && `cerca de ${w} palavras`, z && `zoom ${ZOOMS[z]}`, t && `temperatura ${t}/5 (${TEMPS[t]})`].filter(Boolean).join(" · ");
}

export interface OutlineCtx {
  bible: string; arc: string; chapters: string; states: string; secrets: string; promises: string; characters: string; tamanho: string; world?: string; guides?: string;
}

const ARCHITECT = "Você é o ARQUITETO de um romance em português do Brasil: cuida da estrutura. Use SÓ fatos DECIDIDOS da bíblia; se precisar de algo em aberto, proponha e marque \"(proposta)\". " +
  "Respeite o tamanho decidido. Cheque sempre: o protagonista decide ou só reage? Cada capítulo muda alguma coisa? As mortes importantes foram preparadas? As pistas das reviravoltas foram plantadas antes? As promessas são pagas?";
const CHECKS = `"checagens":[{"gravidade":"alta|media|baixa","texto":"problema concreto e como resolver","capitulo":3}]`;

export function arcMessages(cfg: AgentConfig, ctx: OutlineCtx, structure: Structure, instruction?: string) {
  const beats = structure.beats.map((b) => `- ${b.key} · ${b.name} (~${Math.round(b.pct * 100)}%): ${b.desc}`).join("\n");
  const system = [ARCHITECT,
    `Camada 1 — ARCO DO LIVRO na estrutura "${structure.name}". Para cada momento da estrutura, escreva o que acontece NESTE livro (2 a 4 frases), em que porcentagem cai e em que capítulo aproximado. Diga também quantos capítulos o livro deve ter.`,
    `${JSON_ONLY} Formato: {"capitulos_total":24,"momentos":[{"chave":"…","nome":"…","pct":0.25,"resumo":"…","capitulo":6}],${CHECKS}}`,
    cfg.instructions ? `## Instruções extras do autor\n${cfg.instructions}` : ""].filter(Boolean).join("\n\n");
  const user = [`## Bíblia (decidido)\n${ctx.bible}`, ctx.tamanho && `## Tamanho decidido\n${ctx.tamanho}`, `## Momentos da estrutura\n${beats}`, instruction && `## Pedido do autor\n${instruction}`].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

export function chaptersMessages(cfg: AgentConfig, ctx: OutlineCtx, total: number, words: number, instruction?: string) {
  const system = [ARCHITECT,
    `Camada 2 — LISTA DE CAPÍTULOS: ${total} capítulos de cerca de ${words} palavras em média, seguindo o arco aprovado. Para cada capítulo: título, ponto de vista, o que acontece (3 a 5 frases), o que muda no fim, o momento da estrutura e quando acontece na história (data ou tempo relativo, coerente com o calendário).`,
    `Para cada capítulo, defina também a FORMA: "palavras" (entre ${Math.round(words * 0.5)} e ${Math.round(words * 1.6)}; capítulos de respiro podem ser curtos, os de virada mais longos ou bem curtos e secos), "zoom" (panoramico = resume tempo; equilibrado; close = quase tempo real) e "temperatura" de 1 (calmaria) a 5 (clímax), seguindo a curva de tensão da estrutura — alterne picos e respiros, sem cinco capítulos seguidos na mesma temperatura.`,
    "Monte também: (1) os SEGREDOS da trama — a verdade, quem sabe desde qual capítulo (0 = desde antes do livro) e em que capítulo o leitor descobre; (2) as PROMESSAS — pistas, mistérios, promessas e objetos plantados, com o capítulo em que são plantados e o capítulo em que são pagos.",
    `${JSON_ONLY} Formato: {"capitulos":[{"numero":1,"titulo":"…","pov":"nome","resumo":"…","muda":"…","momento":"chave do momento","quando":"…","palavras":${words},"zoom":"panoramico|equilibrado|close","temperatura":3}],"segredos":[{"titulo":"…","verdade":"…","quem_sabe":[{"nome":"…","desde":0}],"leitor_descobre":12}],"promessas":[{"titulo":"…","tipo":"pista|misterio|promessa|objeto","plantada":2,"paga":18}],${CHECKS}}`,
    cfg.instructions ? `## Instruções extras do autor\n${cfg.instructions}` : ""].filter(Boolean).join("\n\n");
  const user = [`## Bíblia (decidido)\n${ctx.bible}`, `## Arco aprovado\n${ctx.arc}`, ctx.characters && `## Personagens\n${ctx.characters}`, instruction && `## Pedido do autor\n${instruction}`].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

const BRIEF_FORMAT = `{"titulo":"…","pov":"…","local":"lugar","quando":"data ou tempo relativo","hora":"madrugada|manhã|meio-dia|tarde|crepúsculo|noite","clima":"tempo e luz","sentidos":"o que se ouve, cheira, toca e prova aqui (pela paleta do lugar)","tempo_desde_anterior":"…",
"presentes":[{"nome":"…","fisico":"ferimentos, cansaço, quanto de magia ainda tem","emocional":"…","sabe":"…","nao_sabe":"…","quer":"o que quer NESTA cena","esconde":"…","itens":"armas e objetos, em que mão"}],
"objetivo":"…","obstaculo":"…","em_jogo":"…","virada":"…","desfecho":"sim|sim_mas|nao|nao_e","resultado":"o que concretamente acontece no fim","valor":"o valor que muda (confiança, liberdade, vida…)","valor_inicio":"carga ao entrar (+ ou −, em poucas palavras)","valor_fim":"carga ao sair",
"saida":"como cada um sai","gancho":"…","batidas":[{"acao":"o que acontece","subtexto":"o que está por baixo e não é dito","sentidos":"um detalhe sensorial que ancora a batida"}],
"momento":"…","subtrama":"…","tema":"…","pistas":["…"],"pagamentos":["…"],"revela":"informação nova para o leitor","nao_revelar":"o que ainda NÃO pode aparecer",
"regras_mundo":"regras usadas: custo, limite, como aparece na prosa","termos":"termos do glossário usados","tratamento":"como os presentes se tratam (títulos)",
"tipo_cena":"nome do tipo, só se a cena for de um tipo com instrução do autor; senão vazio","registro_luta":"só em cena de um tipo com registros (luta, medo…): em que registro começa e, se trocar, com que gatilho e para qual","palavras":900,"ritmo":"…","proporcao":"diálogo/ação/descrição","estilo":"as regras de estilo que mais pesam nesta cena","limites":"limites de conteúdo que se aplicam",
"estados_saida":[{"nome":"…","onde":"onde está ao fim da cena","fisico":"…","emocional":"…","itens":"o que carrega agora","sabe":"o que descobriu NESTA cena"}],
"objetos":[{"objeto":"objeto importante","com":"quem está com ele","onde":"onde está"}]}`;

export function scenesMessages(cfg: AgentConfig, ctx: OutlineCtx, targets: string, words: number, instruction?: string) {
  const system = [ARCHITECT,
    "Camada 3 — ROTEIRO DE CENAS dos capítulos pedidos. Cada capítulo tem 2 a 5 cenas, somando o tamanho do capítulo. O roteiro de cada cena precisa ter TUDO o que o Escritor precisa para escrever sem adivinhar: preencha todos os campos.",
    "Dramaturgia: toda cena tem um VALOR que muda de carga (de + para −, ou de − para +); se nada muda, não é cena — junte com outra. Prefira desfechos \"sim, mas\" e \"não, e\"; evite vários \"sim\" seguidos. Batidas com subtexto (o que fica por baixo do que se diz) e um detalhe sensorial cada. Hora, clima e sentidos coerentes com o calendário e o lugar.",
    "Forma do capítulo: respeite o tamanho, o ZOOM (panorâmico = resume tempo e cobre muito chão; equilibrado; close = quase tempo real, muito detalhe) e a TEMPERATURA (1 calmaria … 5 clímax) de cada capítulo ao dividir as cenas e escolher o ritmo.",
    "Continuidade cena a cena: preencha \"estados_saida\" de todos os presentes e \"objetos\" para os objetos importantes. O estado de ENTRADA de um personagem é o de SAÍDA da última cena em que ele apareceu (ferimento não some sem cura, objeto não muda de mão sem cena, ninguém esquece o que descobriu).",
    "Continuidade: o estado de cada personagem ao entrar numa cena é o estado em que saiu da anterior (ferimentos, cansaço, magia gasta, objetos, posição); ninguém sabe o que ainda não descobriu; revele segredos só no capítulo marcado; plante e pague as promessas nos capítulos marcados; respeite o custo e o limite da magia e o tratamento entre os personagens.",
    ctx.guides ? `Tipos de cena com instrução do autor: quando uma cena for de um dos tipos abaixo, escreva o nome do tipo em "tipo_cena" (ex.: "luta" para briga, duelo, batalha, emboscada ou violência entre pessoas; NÃO para cena que só fala de luta). Se a instrução do tipo tiver registros, escolha o da cena pelos gatilhos dela e escreva em "registro_luta" (vale para qualquer tipo; ex.: "Começa Cinematográfica; passa a Crua quando o corredor fecha"), com no máximo 2 trocas, e varie o registro principal entre cenas próximas do mesmo tipo.\n\n${ctx.guides}` : "",
    `Também devolva o estado de cada personagem importante no FIM de cada capítulo roteirizado.`,
    `${JSON_ONLY} Formato: {"capitulos":[{"numero":3,"cenas":[${BRIEF_FORMAT}]}],"estados_fim":[{"capitulo":3,"personagem":"…","onde":"…","fisico":"…","emocional":"…","poder":"…","itens":"…","sabe":"o que descobriu até aqui"}],${CHECKS}}`,
    cfg.instructions ? `## Instruções extras do autor\n${cfg.instructions}` : ""].filter(Boolean).join("\n\n");
  const user = [
    `## Bíblia (decidido, inclui o guia de estilo e as regras do mundo)\n${ctx.bible}`,
    `## Arco\n${ctx.arc}`, `## Todos os capítulos\n${ctx.chapters}`,
    ctx.states && `## Estado dos personagens antes destes capítulos\n${ctx.states}`,
    ctx.secrets && `## Segredos (quem sabe desde quando; quando o leitor descobre)\n${ctx.secrets}`,
    ctx.promises && `## Promessas e pagamentos\n${ctx.promises}`,
    ctx.world && `## Lugares (sentidos) e regras do mundo (custo e limites) — use nos campos "sentidos" e "regras_mundo"\n${ctx.world}`,
    `## Capítulos a roteirizar (cada um com o tamanho, o zoom e a temperatura da linha "Forma"; padrão: cerca de ${words} palavras)\n${targets}`,
    instruction && `## Pedido do autor\n${instruction}`,
  ].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

export function castingMessages(cfg: AgentConfig, ctx: OutlineCtx, names: string[], focus?: string) {
  const system = [
    "Você é o DIRETOR DE ELENCO de um romance em português do Brasil. Procure BURACOS no elenco: uma função sem ninguém (mentor, rival, confidente, alguém que morre), o protagonista sem ninguém com quem conversar num trecho longo, o antagonista sem um rosto humano no dia a dia, uma cena do esqueleto sem par para o conflito, uma cultura importante sem representante.",
    "Para os 1 ou 2 buracos mais importantes, proponha 2 ou 3 candidatos cada, já completos. Cada um precisa de algo que só ele faria. Nomes seguindo as regras de nomenclatura e sem parecer com os nomes já usados. " +
      "Diga exatamente onde ele aparece (capítulo e, se houver roteiro, cena), o papel em cada aparição, e o que muda no esqueleto se ele entrar. Se ele morrer, diga quando o leitor precisa se apegar e com que cenas.",
    `${JSON_ONLY} Formato: {"candidatos":[{"lacuna":"o buraco que ele preenche","funcao":"…","porque":"por que o livro precisa dele","nome":"…","resumo":"2 frases","aparencia":"…","voz":"vocabulário, tiques, o que nunca diria","falas":["fala de exemplo","outra fala"],"desejo":"…","medo":"…","segredo":"…","poder":"…","luta":"jeito de lutar","arco":"como começa e como termina","morte":"se morre: quando e como o leitor se apega (ou vazio)","relacoes":[{"com":"nome","tipo":"aliado_de|rival_de|mentor_de|ama|protege|inimigo_de|irmao_de","descricao":"…"}],"aparicoes":[{"capitulo":4,"cena":2,"papel":"…"}],"mudancas":[{"capitulo":4,"cena":null,"mudanca":"…"}]}]}`,
    cfg.instructions ? `## Instruções extras do autor\n${cfg.instructions}` : ""].filter(Boolean).join("\n\n");
  const user = [`## Bíblia (decidido)\n${ctx.bible}`, ctx.characters && `## Personagens existentes\n${ctx.characters}`, ctx.chapters && `## Esqueleto (capítulos e cenas)\n${ctx.chapters}`,
    `## Nomes já usados\n${names.join(", ") || "(nenhum)"}`, focus && `## O autor pediu\n${focus}`].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

export function normChecks(v: unknown): Check[] {
  return (Array.isArray(v) ? v : []).filter((c: any) => c?.texto).slice(0, 20).map((c: any) => ({
    gravidade: ["alta", "media", "baixa"].includes(c.gravidade) ? c.gravidade : "media", texto: S(c.texto, 800),
    capitulo: Number.isInteger(Number(c.capitulo)) && c.capitulo != null ? Number(c.capitulo) : null,
  }));
}
