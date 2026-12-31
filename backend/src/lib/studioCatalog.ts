// Criação com o Condutor: fases, tópicos que cada fase precisa cobrir e seções da bíblia.
// O Condutor conversa livremente, mas usa estas listas como roteiro e as chaves dos tópicos para gravar decisões.

export interface Topic { key: string; title: string; guide: string; required?: boolean; }
export interface Phase { key: string; title: string; goal: string; topics: Topic[]; materialize: string; }

const T = (key: string, title: string, guide: string, required = false): Topic => ({ key, title, guide, required });

export const SECTIONS: Record<string, string> = {
  intencao: "Intenção", premissa: "Premissa", trama: "Trama e segredos", estilo: "Voz e estilo",
  mundo: "Mundo", magia: "Magia", nomes: "Nomenclatura e fala", glossario: "Glossário",
  personagens: "Personagens", lugares: "Lugares", tempo: "Linha do tempo", estrutura: "Estrutura", outros: "Outros",
};

export const PHASES: Phase[] = [
  {
    key: "intencao", title: "Intenção",
    goal: "Entender por que este livro existe, para quem é e o que o autor quer sentir. Comece SEMPRE pela cena que ele mais quer escrever.",
    materialize: "intencao",
    topics: [
      T("intencao.cena_desejada", "A cena que o autor mais quer escrever", "Pergunta aberta, sem opções: peça para descrever do jeito que vier. É o centro de tudo o que vem depois.", true),
      T("intencao.comparaveis", "Obras de referência", "Livros, filmes ou séries com o sentimento desejado; o que ele gosta em cada um e o que NÃO quer deles. Avise se algo se parecer demais com uma obra conhecida."),
      T("intencao.leitor", "Leitor", "Idade e o que esse leitor já leu."),
      T("intencao.genero", "Gênero e subgênero", "Ofereça opções concretas (fantasia épica, militar, sombria, urbana, romantasia, progressão…).", true),
      T("intencao.tamanho", "Tamanho", "Livro único, duologia, trilogia, série; páginas ou palavras por livro."),
      T("intencao.tom", "Tom", "Quão sombrio (1 a 5), quanto humor, se a linguagem dos diálogos pode ser suja.", true),
      T("intencao.limites", "Limites de conteúdo", "Violência gráfica, violência sexual, morte de crianças, tortura: o que pode, o que não pode, o que só com propósito.", true),
      T("intencao.lingua", "Língua e registro", "Ex.: português do Brasil, diálogos coloquiais, narração simples."),
    ],
  },
  {
    key: "nucleo", title: "Núcleo da história",
    goal: "Fechar protagonista, desejo e necessidade, antagonista, o que está em jogo, o final e os segredos. Ao terminar, proponha logline, sinopse curta e sinopse ampla para aprovação (como PROPOSTA, item a item).",
    materialize: "nucleo",
    topics: [
      T("nucleo.protagonista", "Protagonista e situação inicial", "Quem é e como está a vida dele no começo.", true),
      T("nucleo.desejo_necessidade", "Desejo × necessidade", "O que ele quer (externo), do que precisa (interno) e por que os dois brigam.", true),
      T("nucleo.incidente", "Incidente", "O acontecimento que tira o protagonista da rotina."),
      T("nucleo.obstaculo", "Obstáculo principal", "Pessoa, sistema ou ele mesmo."),
      T("nucleo.antagonista", "Antagonista", "Quem é, o que ELE quer e por que acha que está certo.", true),
      T("nucleo.em_jogo", "O que está em jogo", "O que se perde se o protagonista falhar."),
      T("nucleo.final", "Final", "Vitória, vitória amarga, derrota ou aberto — e a imagem final, se já existir.", true),
      T("trama.segredos", "Segredos e reviravoltas", "Cada segredo: qual é, quem sabe, quando o leitor descobre. Grave um item por segredo (chave trama.segredo.<nome>)."),
      T("nucleo.tema", "Tema e motivos", "O que o livro está dizendo; imagens ou objetos que vão se repetir."),
      T("premissa.logline", "Logline", "Proponha ao fim da fase, para aprovação."),
      T("premissa.sinopse_curta", "Sinopse curta", "Um parágrafo. Proponha ao fim da fase."),
      T("premissa.sinopse_ampla", "Sinopse ampla", "Do começo ao fim, 3 a 5 parágrafos. Proponha ao fim da fase."),
    ],
  },
  {
    key: "voz", title: "Voz e estilo",
    goal: "Fixar a voz cedo. Comece pela ferramenta \"amostras\": a cena desejada escrita em 3 estilos diferentes para o autor escolher. Depois ponto de vista, tempo verbal, ritmo e as regras de estilo iniciais.",
    materialize: "voz",
    topics: [
      T("estilo.amostra", "Amostra de voz escolhida", "Use a ferramenta \"amostras\" com a cena desejada; grave a escolhida (e o que o autor ajustou) como referência.", true),
      T("estilo.pov", "Ponto de vista", "Primeira pessoa, terceira limitada, vários POVs? Quem são os POVs?", true),
      T("estilo.tempo_verbal", "Tempo verbal", "Passado ou presente."),
      T("estilo.ritmo", "Ritmo da prosa", "Frases curtas e secas ou longas e descritivas; quanto de descrição."),
      T("estilo.referencia", "Referência de prosa", "\"Escreve como X\" (opcional)."),
      T("estilo.capitulo", "Tamanho do capítulo", "Em palavras."),
      T("estilo.combate", "Cenas de luta", "Pergunte se o livro tem lutas (briga, duelo, batalha, violência entre pessoas). Se não tiver, grave \"Sem cenas de luta.\". Se tiver, use a ferramenta \"amostras\" com \"tipo\":\"luta\": a mesma luta sai em três registros — Crua (sobrevivência, erro e corpo), Cinematográfica (espaço claro, um golpe puxa o outro) e Por dentro (decisão e custo humano). Depois pergunte qual é o principal do livro ou se ele quer os três, trocando conforme o momento da luta (é o que você recomenda quando o livro tem lutas de tipos diferentes), quanto de sangue aparece e se há referência. Grave tudo num item só, começando por \"Registro principal: Crua | Cinematográfica | Por dentro | os três, conforme o momento.\". Essa decisão vira a Diretriz de combate, que os agentes seguem nas cenas de luta.", true),
      T("estilo.regras", "Regras de estilo iniciais", "Proponha as regras do guia padrão (uma por item, chave estilo.regra.<nome>, com exemplo errado e certo) para o autor aprovar, recusar ou ajustar uma a uma."),
    ],
  },
  {
    key: "mundo", title: "Mundo",
    goal: "Construir SÓ o que a história usa, começando pelas cenas. Magia na ordem: o que faz na cena desejada → origem → tipos → preço e limite → ativação → força → sociedade → como aparece na prosa → nomes só no fim. Depois cenário, nomenclatura e lugares.",
    materialize: "mundo",
    topics: [
      T("magia.na_cena", "O que a magia faz na cena desejada", "Se o mundo não tem magia nem extraordinário, grave isso e pule a magia.", true),
      T("magia.origem", "Origem e quem tem", "De onde vem; quem tem e quem não tem; nasce com ou se aprende."),
      T("magia.tipos", "Tipos", "Poucos e fáceis de entender ganham de muitos e complexos."),
      T("magia.preco_limite", "Preço e limite", "O preço, o limite e o que ela NÃO consegue fazer. A magia cansa.", true),
      T("magia.ativacao", "Ativação", "Sempre ativa ou só quando usa? Escapa com emoção?"),
      T("magia.forca", "O que define quem é forte", "Ex.: controle + potencial."),
      T("magia.sociedade", "Como a sociedade trata quem tem e quem não tem", ""),
      T("magia.na_prosa", "Como a magia aparece na prosa", "O que quem está perto vê, ouve e sente; palavras boas; uma frase de exemplo por tipo.", true),
      T("magia.nomes", "Nomes da magia", "Só depois do funcionamento fechado: o nome do poder, de quem usa e de cada tipo."),
      T("mundo.abertura", "Onde a história começa", "O primeiro lugar que o leitor vê.", true),
      T("mundo.poder", "Quem manda e o conflito político", "O conflito que toca o protagonista."),
      T("mundo.ameaca", "Guerra, império ou ameaça", "E a crença ou ideia que move o outro lado."),
      T("nomes.sonoridade", "Sonoridade e regras de nomes", "Sons, sílabas, estrutura de nomes de pessoas e famílias."),
      T("nomes.titulos", "Títulos e tratamento", "Como as pessoas com poder são chamadas e como se dirigem a elas; tratamento formal e informal."),
      T("nomes.lugares", "Nomes de países, cidades e instituições", "Também missões e batalhas passadas. Use a ferramenta \"nomes\" quando ajudar."),
      T("nomes.proibidas", "Palavras proibidas", "Anacronismos e termos do nosso mundo que não podem aparecer."),
      T("nomes.narrador", "Vocabulário do narrador", "Quanto de termo inventado, registro."),
      T("glossario.termos", "Glossário", "Termos inventados com significado fixo (um item por termo, chave glossario.<termo>). Línguas inventadas só se forem usadas em cena."),
      T("lugares.paleta", "Paleta dos lugares recorrentes", "Para cada lugar que volta: sons, cheiros, luz (chave lugares.<nome>)."),
      T("tempo.calendario", "Calendário e datas-base", "Ano atual da história, idades e datas da história de fundo, para não haver contradição de datas e idades."),
    ],
  },
  {
    key: "elenco", title: "Elenco",
    goal: "Fechar cada personagem importante. Grave por personagem com chaves personagem.<slug>.<campo> (campos: funcao, desejo, medo, segredo, voz, falas, relacoes, poder, arco, morte). Mostre dinâmicas com trechos curtos de diálogo, não com descrições.",
    materialize: "elenco",
    topics: [
      T("personagem.protagonista", "Protagonista completo", "Função, desejo, medo, segredo, voz (vocabulário, tiques, o que nunca diria, duas falas de exemplo), relações, poder e jeito de lutar, arco.", true),
      T("personagem.antagonista", "Antagonista completo", "Mesmos campos.", true),
      T("personagem.apoio", "Elenco de apoio", "Aliados, rival, mentor, confidente. Cada um precisa de algo que só ele faria."),
      T("personagem.mortes", "Quem morre", "Se alguém vai morrer: quando o leitor precisa se apegar e com que cenas."),
      T("personagem.relacoes", "Mapa de relações", "Quem briga com quem, quem protege quem."),
    ],
  },
  {
    key: "estrutura", title: "Estrutura e roteiro",
    goal: "Montar a estrutura em camadas, cada uma aprovada antes da próxima: escolher a estrutura narrativa → arco do livro → lista de capítulos (com segredos e promessas) → roteiro completo das cenas do primeiro bloco. O trabalho pesado é do Arquiteto (ferramenta \"arquiteto\"); o autor revisa e aprova cada camada na tela Roteiro. Ofereça também o Diretor de elenco (ferramenta \"elenco\") quando o esqueleto existir.",
    materialize: "",
    topics: [
      T("estrutura.modelo", "Estrutura narrativa", "Ofereça as estruturas da lista abaixo com a sua recomendação para ESTE livro.", true),
      T("estrutura.arco", "Arco do livro aprovado", "Peça ao Arquiteto (camada arco) e espere o autor aprovar na tela Roteiro.", true),
      T("estrutura.capitulos", "Lista de capítulos aprovada", "Peça ao Arquiteto (camada capitulos) depois do arco aprovado.", true),
      T("estrutura.roteiro", "Roteiro das primeiras cenas aprovado", "Peça ao Arquiteto (camada cenas) para os 2 ou 3 primeiros capítulos.", true),
    ],
  },
];

export const PHASE_BY_KEY = new Map(PHASES.map((p) => [p.key, p]));
export const PHASE_ORDER = PHASES.map((p) => p.key);

/** Guia de estilo padrão do documento do autor: o Condutor propõe estas regras na fase de voz. */
export const DEFAULT_STYLE_RULES = [
  "Sem frases de efeito, nem no diálogo nem na narração. Personagem não fala em aforismo. Errado: \"Força com raiva não escolhe onde bate.\" Certo: \"Quando eu ficava com raiva, eu não sabia quanto estava usando. Ou batia de menos, ou batia demais.\"",
  "Sem diálogo eco: a resposta não repete a fala anterior.",
  "Não explicar o mundo cedo. O leitor aprende pela ação. Não repetir o que já foi mostrado.",
  "Frases completas, que dizem o que querem dizer.",
  "Nomear as coisas; não inventar metáfora para fugir de dizer o que é. Errado: uma descrição poética da presença de cada inimigo. Certo: \"Cada um estava com o poder ativado. Um era forte, outro era rápido.\"",
  "Mas não repetir rótulos: nomeia uma vez, quando importa; depois a ação mostra.",
  "Continuidade física: posição, mão, arma, número de inimigos, ferimentos.",
  "Apresentações curtas: a personalidade aparece no diálogo e na ação.",
  "Dar nome às coisas: lugares, missões, batalhas, instituições.",
  "A magia cansa e tem limite. Respeitar sempre.",
  "Nunca deixar rascunho de pensamento no texto (\"Hmm\", notas, alternativas).",
];

/** Progresso de uma fase: tópicos com algum item (decidido, proposta ou em aberto) gravado. */
export function phaseProgress(phase: Phase, keys: string[]) {
  const covered = phase.topics.filter((t) => keys.some((k) => k === t.key || k.startsWith(`${t.key}.`) ||
    (t.key === "personagem.apoio" && /^personagem\.(?!protagonista|antagonista)[^.]+\./.test(k)) ||
    (t.key === "glossario.termos" && k.startsWith("glossario.")) || (t.key === "lugares.paleta" && k.startsWith("lugares.")) ||
    (t.key === "trama.segredos" && k.startsWith("trama.segredo")) || (t.key === "estilo.regras" && k.startsWith("estilo.regra."))));
  return { covered: covered.map((t) => t.key), total: phase.topics.length, requiredMissing: phase.topics.filter((t) => t.required && !covered.includes(t)).map((t) => t.key) };
}
