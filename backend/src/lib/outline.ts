// Estrutura e roteiro: instruções do Arquiteto (arco → capítulos → cenas com roteiro completo) e do Diretor de elenco,
// o formato do roteiro de cena e o texto que o Escritor recebe para cada cena.
import type { AgentConfig } from "./agentRunner";
import { JSON_ONLY } from "./jsonAgent";
import type { Structure } from "./structures";

export interface Present { nome: string; fisico?: string; emocional?: string; sabe?: string; nao_sabe?: string; quer?: string; esconde?: string; itens?: string; }
export interface SceneBrief {
  titulo?: string; pov?: string; local?: string; quando?: string; tempo_desde_anterior?: string;
  presentes?: Present[];
  objetivo?: string; obstaculo?: string; em_jogo?: string; virada?: string; resultado?: string; saida?: string; gancho?: string;
  batidas?: string[];
  momento?: string; subtrama?: string; tema?: string; pistas?: string[]; pagamentos?: string[]; revela?: string; nao_revelar?: string;
  regras_mundo?: string; termos?: string; tratamento?: string;
  palavras?: number; ritmo?: string; proporcao?: string; estilo?: string; limites?: string;
  ajustes?: string[];
}
export interface Check { gravidade: "alta" | "media" | "baixa"; texto: string; capitulo?: number | null; }

const S = (v: unknown, max = 2000) => (v == null ? "" : String(v).trim().slice(0, max));
const LIST = (v: unknown, max = 12) => (Array.isArray(v) ? v.map((x) => S(x, 600)).filter(Boolean).slice(0, max) : []);

export function normalizeBrief(b: any): SceneBrief {
  if (!b || typeof b !== "object") return {};
  const presentes = (Array.isArray(b.presentes) ? b.presentes : []).filter((p: any) => p?.nome).slice(0, 14).map((p: any) => ({
    nome: S(p.nome, 120), fisico: S(p.fisico, 400), emocional: S(p.emocional, 400), sabe: S(p.sabe, 600), nao_sabe: S(p.nao_sabe, 600),
    quer: S(p.quer, 400), esconde: S(p.esconde, 400), itens: S(p.itens, 300),
  }));
  return {
    titulo: S(b.titulo, 160), pov: S(b.pov, 120), local: S(b.local, 400), quando: S(b.quando, 300), tempo_desde_anterior: S(b.tempo_desde_anterior, 200),
    presentes,
    objetivo: S(b.objetivo), obstaculo: S(b.obstaculo), em_jogo: S(b.em_jogo), virada: S(b.virada), resultado: S(b.resultado), saida: S(b.saida), gancho: S(b.gancho),
    batidas: LIST(b.batidas, 15),
    momento: S(b.momento, 200), subtrama: S(b.subtrama, 400), tema: S(b.tema, 400), pistas: LIST(b.pistas), pagamentos: LIST(b.pagamentos),
    revela: S(b.revela), nao_revelar: S(b.nao_revelar),
    regras_mundo: S(b.regras_mundo), termos: S(b.termos, 1200), tratamento: S(b.tratamento, 1200),
    palavras: Math.max(150, Math.min(6000, Math.round(Number(b.palavras) || 900))), ritmo: S(b.ritmo, 300), proporcao: S(b.proporcao, 300),
    estilo: S(b.estilo, 1500), limites: S(b.limites, 800), ajustes: LIST(b.ajustes, 20),
  };
}

/** O roteiro de uma cena como texto para o Escritor (e para os outros agentes). */
export function sceneBriefText(b: SceneBrief) {
  const L: string[] = [];
  const add = (label: string, v?: string) => { if (v && v.trim()) L.push(`${label}: ${v.trim()}`); };
  const list = (label: string, v?: string[]) => { if (v?.length) L.push(`${label}:\n${v.map((x) => `- ${x}`).join("\n")}`); };
  L.push("### Onde e quando");
  add("Ponto de vista", b.pov); add("Local", b.local); add("Quando", b.quando); add("Tempo desde a cena anterior", b.tempo_desde_anterior);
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
  add("Resultado", b.resultado); add("Como cada um sai", b.saida); add("Gancho", b.gancho);
  list("Batidas, em ordem", b.batidas);
  L.push("### Função na trama");
  add("Momento da estrutura", b.momento); add("Subtrama", b.subtrama); add("Tema", b.tema); list("Pistas a plantar", b.pistas); list("Promessas a pagar", b.pagamentos);
  add("O leitor descobre", b.revela); add("NÃO pode ser revelado ainda", b.nao_revelar);
  L.push("### Regras do mundo nesta cena");
  add("Regras (magia: custo, limite, como aparece na prosa)", b.regras_mundo); add("Termos do glossário", b.termos); add("Títulos e tratamento entre os presentes", b.tratamento);
  L.push("### Forma");
  add("Tamanho", b.palavras ? `cerca de ${b.palavras} palavras` : ""); add("Ritmo", b.ritmo); add("Proporção", b.proporcao); add("Regras de estilo que mais pesam aqui", b.estilo); add("Limites de conteúdo", b.limites);
  list("Ajustes marcados pelo autor ou pelo elenco", b.ajustes);
  return L.filter((l, i) => !(l.startsWith("###") && (L[i + 1] === undefined || L[i + 1].startsWith("###")))).join("\n");
}

export interface OutlineCtx {
  bible: string; arc: string; chapters: string; states: string; secrets: string; promises: string; characters: string; tamanho: string;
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
    `Camada 2 — LISTA DE CAPÍTULOS: ${total} capítulos de cerca de ${words} palavras, seguindo o arco aprovado. Para cada capítulo: título, ponto de vista, o que acontece (3 a 5 frases), o que muda no fim, o momento da estrutura e quando acontece na história (data ou tempo relativo, coerente com o calendário).`,
    "Monte também: (1) os SEGREDOS da trama — a verdade, quem sabe desde qual capítulo (0 = desde antes do livro) e em que capítulo o leitor descobre; (2) as PROMESSAS — pistas, mistérios, promessas e objetos plantados, com o capítulo em que são plantados e o capítulo em que são pagos.",
    `${JSON_ONLY} Formato: {"capitulos":[{"numero":1,"titulo":"…","pov":"nome","resumo":"…","muda":"…","momento":"chave do momento","quando":"…"}],"segredos":[{"titulo":"…","verdade":"…","quem_sabe":[{"nome":"…","desde":0}],"leitor_descobre":12}],"promessas":[{"titulo":"…","tipo":"pista|misterio|promessa|objeto","plantada":2,"paga":18}],${CHECKS}}`,
    cfg.instructions ? `## Instruções extras do autor\n${cfg.instructions}` : ""].filter(Boolean).join("\n\n");
  const user = [`## Bíblia (decidido)\n${ctx.bible}`, `## Arco aprovado\n${ctx.arc}`, ctx.characters && `## Personagens\n${ctx.characters}`, instruction && `## Pedido do autor\n${instruction}`].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

const BRIEF_FORMAT = `{"titulo":"…","pov":"…","local":"lugar (com o que se vê, ouve e cheira, pela paleta do lugar)","quando":"data, hora, clima","tempo_desde_anterior":"…",
"presentes":[{"nome":"…","fisico":"ferimentos, cansaço, quanto de magia ainda tem","emocional":"…","sabe":"…","nao_sabe":"…","quer":"o que quer NESTA cena","esconde":"…","itens":"armas e objetos, em que mão"}],
"objetivo":"…","obstaculo":"…","em_jogo":"…","virada":"…","resultado":"sim, mas… / não, e…","saida":"como cada um sai","gancho":"…","batidas":["…"],
"momento":"…","subtrama":"…","tema":"…","pistas":["…"],"pagamentos":["…"],"revela":"informação nova para o leitor","nao_revelar":"o que ainda NÃO pode aparecer",
"regras_mundo":"regras usadas: custo, limite, como aparece na prosa","termos":"termos do glossário usados","tratamento":"como os presentes se tratam (títulos)",
"palavras":900,"ritmo":"…","proporcao":"diálogo/ação/descrição","estilo":"as regras de estilo que mais pesam nesta cena","limites":"limites de conteúdo que se aplicam"}`;

export function scenesMessages(cfg: AgentConfig, ctx: OutlineCtx, targets: string, words: number, instruction?: string) {
  const system = [ARCHITECT,
    "Camada 3 — ROTEIRO DE CENAS dos capítulos pedidos. Cada capítulo tem 2 a 5 cenas, somando o tamanho do capítulo. O roteiro de cada cena precisa ter TUDO o que o Escritor precisa para escrever sem adivinhar: preencha todos os campos.",
    "Continuidade: o estado de cada personagem ao entrar numa cena é o estado em que saiu da anterior (ferimentos, cansaço, magia gasta, objetos, posição); ninguém sabe o que ainda não descobriu; revele segredos só no capítulo marcado; plante e pague as promessas nos capítulos marcados; respeite o custo e o limite da magia e o tratamento entre os personagens.",
    `Também devolva o estado de cada personagem importante no FIM de cada capítulo roteirizado.`,
    `${JSON_ONLY} Formato: {"capitulos":[{"numero":3,"cenas":[${BRIEF_FORMAT}]}],"estados_fim":[{"capitulo":3,"personagem":"…","onde":"…","fisico":"…","emocional":"…","poder":"…","itens":"…","sabe":"o que descobriu até aqui"}],${CHECKS}}`,
    cfg.instructions ? `## Instruções extras do autor\n${cfg.instructions}` : ""].filter(Boolean).join("\n\n");
  const user = [
    `## Bíblia (decidido, inclui o guia de estilo e as regras do mundo)\n${ctx.bible}`,
    `## Arco\n${ctx.arc}`, `## Todos os capítulos\n${ctx.chapters}`,
    ctx.states && `## Estado dos personagens antes destes capítulos\n${ctx.states}`,
    ctx.secrets && `## Segredos (quem sabe desde quando; quando o leitor descobre)\n${ctx.secrets}`,
    ctx.promises && `## Promessas e pagamentos\n${ctx.promises}`,
    `## Capítulos a roteirizar (cerca de ${words} palavras cada)\n${targets}`,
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
