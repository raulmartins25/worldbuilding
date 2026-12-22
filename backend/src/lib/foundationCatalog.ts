// Fundação do livro: etapas, banco de perguntas e estruturas narrativas.
// quick = entra no modo rápido; as demais só no modo completo. type "text" = resposta livre (sem opções da IA).

export interface FQuestion { key: string; q: string; why: string; quick?: boolean; type?: "choice" | "text" | "names"; }
export interface FStage { key: string; title: string; intro: string; questions: FQuestion[]; followups: { rapido: number; completo: number }; }

const Q = (key: string, q: string, why: string, quick = false, type: FQuestion["type"] = "choice"): FQuestion => ({ key, q, why, quick, type });

// ── personagens: perguntas por papel ──
export const CHAR_ROLES: { key: string; label: string; quick: boolean }[] = [
  { key: "prota", label: "Protagonista", quick: true },
  { key: "antag", label: "Antagonista", quick: true },
  { key: "aliado", label: "Aliado principal", quick: true },
  { key: "mentor", label: "Mentor ou figura de autoridade", quick: false },
  { key: "afeto", label: "Interesse amoroso ou laço afetivo", quick: false },
  { key: "rival", label: "Rival ou espelho do protagonista", quick: false },
];
export function charQuestions(role: string, label: string, roleQuick: boolean): FQuestion[] {
  const base: [string, string, string, boolean, FQuestion["type"]?][] = [
    ["nome", "Qual o nome?", "O nome carrega cultura, classe e som — e precisa soar diferente dos outros.", true, "names"],
    ["conceito", "Quem é essa pessoa, em uma frase?", "Um conceito claro evita personagens genéricos.", true],
    ["desejo", "O que essa pessoa QUER, conscientemente?", "O desejo move as cenas: sem ele, o personagem só reage.", true],
    ["necessidade", "Do que ela PRECISA de verdade (e ainda não sabe)?", "A distância entre querer e precisar é o arco.", roleQuick && role !== "aliado"],
    ["ferida", "Que ferida do passado ainda a governa?", "A ferida explica escolhas ruins de forma crível.", false],
    ["mentira", "Que mentira ela acredita sobre si ou sobre o mundo?", "A mentira é o que o arco precisa quebrar.", role === "prota"],
    ["segredo", "Que segredo ela guarda?", "Segredos geram tensão e reviravoltas baratas de manter.", false],
    ["forca", "Qual a maior força ou habilidade dela?", "Mostra como ela vence — e o que o enredo deve testar.", false],
    ["falha", "Qual a falha que mais atrapalha?", "Falhas ativas geram conflito sem precisar de vilão.", role === "prota"],
    ["arco", "Como ela muda do começo ao fim? (de… para…)", "O arco amarra personagem e trama no clímax.", role === "prota" || role === "antag"],
    ["voz", "Como ela fala? (ritmo, vocabulário, manias, o que evita dizer)", "A voz diferencia falas sem precisar de tags — e alimenta o revisor de Diálogo.", roleQuick],
    ["aparencia", "Que detalhe físico marcante a identifica?", "Um detalhe concreto vale mais que uma descrição completa.", false],
    ["relacao", "Qual a relação dela com o protagonista?", "Relações definem o que está em jogo entre eles.", role !== "prota"],
  ];
  if (role === "antag") base.splice(3, 0, ["porque_certo", "Por que o antagonista acredita estar certo?", "Antagonistas convencidos de que são os heróis assustam mais.", true]);
  return base.map(([k, q, why, quick, type]) => ({ key: `${role}.${k}`, q, why, quick: !!quick, type: type ?? "choice" }));
}

export const STAGES: FStage[] = [
  { key: "semente", title: "Semente", followups: { rapido: 1, completo: 3 },
    intro: "Conte a ideia do jeito que vier — pode falar. Tudo o que vem depois parte daqui.",
    questions: [
      Q("ideia", "Qual é a ideia do livro? Conte do jeito que vier: uma cena, um personagem, um \"e se…?\".", "É a semente: todas as opções das próximas perguntas vão desdobrar esta ideia, nunca contrariá-la.", true, "text"),
      Q("sentimento", "Que sentimento o leitor deve levar ao fechar o livro?", "O efeito final orienta tom, ritmo e o tipo de desfecho.", true),
      Q("comparaveis", "Ele é como quais livros, filmes ou séries? (\"X encontra Y\")", "Comparáveis definem expectativas de público e de mercado.", true),
      Q("faisca", "Qual é a imagem ou cena que primeiro te fez querer escrever isso?", "A cena-faísca costuma virar o coração emocional do livro.", false, "text"),
      Q("porque_agora", "Por que essa história precisa ser contada agora, por você?", "A motivação pessoal ajuda a escolher o tema e a sustentar a escrita.", false),
    ] },
  { key: "premissa", title: "Premissa e tema", followups: { rapido: 1, completo: 4 },
    intro: "O contrato com o leitor: gênero, tom, quem conta a história e sobre o que ela realmente é.",
    questions: [
      Q("genero", "Qual o gênero e subgênero?", "O gênero dita convenções que o leitor espera ver cumpridas (ou subvertidas com intenção).", true),
      Q("publico", "Para quem é o livro?", "Público define linguagem, temas aceitáveis e tamanho.", true),
      Q("tom", "Qual o tom predominante?", "Tom consistente é o que faz o mundo parecer real.", true),
      Q("situacao", "Qual a situação inicial do protagonista?", "É o 'antes' que o livro vai destruir.", true),
      Q("incidente", "Que acontecimento tira o protagonista da rotina?", "O incidente incitante é onde a história começa de verdade.", true),
      Q("objetivo", "O que o protagonista precisa conseguir?", "Um objetivo concreto dá direção a cada capítulo.", true),
      Q("obstaculo", "O que mais impede esse objetivo?", "Sem obstáculo forte não há história, só um passeio.", true),
      Q("em_jogo", "O que está em jogo se ele falhar?", "As consequências dão peso às cenas.", true),
      Q("tema", "Qual a pergunta que o livro explora? (o tema, em forma de pergunta)", "Tema em forma de pergunta evita sermão e guia o clímax.", true),
      Q("promessa", "Qual a promessa ao leitor? (o tipo de experiência que ele vai ter)", "Promessas cumpridas fazem o leitor confiar; quebradas, desistir.", false),
      Q("pov", "Quem narra? (pessoa narrativa e quantos pontos de vista)", "O ponto de vista decide o que o leitor sabe e quando.", true),
      Q("tempo_verbal", "Em que tempo verbal?", "Passado e presente mudam o ritmo e a sensação de urgência.", true),
      Q("estilo", "Como é a prosa? (enxuta, lírica, cinematográfica, irônica…)", "Vira regra do Guia de Estilo para todos os agentes.", true),
      Q("tamanho", "Qual o tamanho do livro? (palavras e número de capítulos)", "Define o ritmo, o número de subtramas e o esqueleto.", true),
      Q("limites", "O que fica de fora? (violência explícita, sexo, linguagem, temas sensíveis)", "Limites claros evitam reescritas e mantêm o tom.", false),
      Q("final", "Que tipo de final? (feliz, agridoce, trágico, aberto)", "Saber o tipo de final permite plantar o caminho até ele.", false),
    ] },
  { key: "mundo", title: "Mundo", followups: { rapido: 2, completo: 8 },
    intro: "Onde e quando a história acontece, e o que faz este mundo funcionar diferente do nosso.",
    questions: [
      Q("escala", "Qual a escala do mundo da história? (um bairro, uma cidade, um reino, um continente…)", "Escala define quantas culturas e lugares você precisa criar.", true),
      Q("epoca", "Em que época ou nível de tecnologia ele vive?", "Tecnologia limita comunicação, viagem e violência — e a trama.", true),
      Q("geografia", "Que paisagem e clima dominam?", "Geografia molda economia, cultura e conflitos.", true),
      Q("singular", "O que torna este mundo diferente de qualquer outro?", "O elemento singular é o que o leitor vai lembrar.", true),
      Q("poder", "Quem manda e como? (sistema político)", "Estruturas de poder criam vilões, regras e rebeldes.", true),
      Q("economia", "Do que o mundo vive? (economia, recursos, moeda)", "Dinheiro e escassez explicam motivações sem discurso.", false),
      Q("classes", "Como a sociedade se divide? (classes, castas, espécies)", "Divisões sociais geram conflito constante e cenas tensas.", true),
      Q("cotidiano", "Como é um dia comum para gente comum?", "Detalhes do cotidiano fazem o mundo parecer vivido.", false),
      Q("sobrenatural", "Existe magia, sobrenatural ou tecnologia extraordinária? Como ela é?", "Define o que é possível — e o que não pode resolver o enredo.", true),
      Q("magia_fonte", "De onde vem esse poder?", "A fonte define quem controla o poder e por quê.", true),
      Q("magia_custo", "Qual o custo de usar esse poder?", "Poder sem custo destrói a tensão; o custo é o que dói.", true),
      Q("magia_limite", "Qual o limite que ele nunca ultrapassa?", "Limites claros permitem soluções inteligentes, não convenientes.", true),
      Q("magia_quem", "Quem pode usar, e como a sociedade vê quem usa?", "Acesso desigual ao poder gera política e preconceito.", false),
      Q("religiao", "No que as pessoas acreditam? (religiões, cultos, superstições)", "Crenças movem multidões e justificam crueldades.", false),
      Q("mito", "Qual o mito de origem que todos conhecem?", "Mitos dão profundidade e escondem verdades úteis à trama.", false),
      Q("passado", "Que grande evento do passado ainda pesa no presente?", "O passado não resolvido alimenta o conflito atual.", true),
      Q("conflito", "Qual a grande tensão do mundo agora?", "A tensão de fundo dá contexto e urgência à história pessoal.", true),
      Q("segredo", "Que verdade sobre o mundo está escondida?", "Segredos do mundo viram revelações de meio e de fim de livro.", false),
      Q("lugares", "Quais são os 3 lugares mais importantes da história?", "Lugares recorrentes ganham personalidade e viram cenários memoráveis.", true),
      Q("faccoes", "Quais grupos ou facções disputam algo?", "Facções dão lados para os personagens escolherem.", true),
      Q("leis", "Que lei, costume ou tabu ninguém pode quebrar?", "Um tabu forte é uma bomba esperando o protagonista.", false),
      Q("perigos", "Quais os perigos do mundo? (criaturas, doenças, ambiente, crime)", "Perigos concretos tornam qualquer viagem uma cena.", false),
      Q("magia_sinais", "Como se percebe que alguém usou esse poder? (marcas, sinais, rastros, efeitos no corpo)", "Sinais visíveis criam suspeita, perseguição e cenas de investigação.", false),
      Q("transporte", "Como as pessoas viajam e mandam notícias à distância?", "Velocidade da informação e da viagem define o ritmo da trama.", false),
      Q("guerra", "Como se luta? (armas, exércitos, duelos, táticas)", "O jeito de lutar define as cenas de ação e quem tem vantagem.", false),
      Q("cultura", "O que as pessoas comem, celebram e criam? (comida, festas, arte, música)", "Cultura material dá cheiro, som e sabor às cenas.", false),
      Q("morte", "O que acontece com os mortos? (ritos, crenças, lugares)", "A relação com a morte revela os valores mais profundos de um povo.", false),
      Q("saude", "Como se cura e como se adoece? (medicina, curandeiros, epidemias)", "Ferimentos e doenças têm consequências reais na história.", false),
      Q("fauna", "Que animais e plantas existem e importam? (montarias, pragas, plantas raras)", "Fauna e flora próprias distinguem o mundo do nosso.", false),
    ] },
  { key: "linguistica", title: "Linguística e nomenclatura", followups: { rapido: 2, completo: 6 },
    intro: "Como as pessoas falam, como tudo se chama e como o texto mostra o mundo (inclusive a magia). Isso vira regra para os nomes, os diálogos e a narração.",
    questions: [
      Q("idiomas", "Quais idiomas existem e quem fala cada um?", "Idiomas diferentes marcam fronteiras culturais e de classe.", true),
      Q("som", "Qual a sonoridade da cultura principal? (sons, sílabas, letras que aparecem e que nunca aparecem)", "Uma fonologia consistente faz os nomes parecerem do mesmo lugar.", true),
      Q("nomes_pessoas", "Como são os nomes de pessoas? (estrutura, tamanho, sobrenome, apelidos)", "Regras de nome evitam um elenco com nomes de mundos diferentes.", true),
      Q("nomes_familia", "Como funcionam sobrenomes, linhagens e casas?", "Linhagem no nome conta história e status sem explicação.", false),
      Q("titulos_poder", "Como as pessoas com poder devem ser chamadas? (governantes, nobres, sacerdotes, comandantes, juízes, mestres de magia — o título e como alguém se dirige a cada um)", "Títulos e tratamentos revelam hierarquia em cada fala, sem precisar explicar.", true),
      Q("tratamento", "Como as pessoas se tratam no dia a dia? (formal e informal, entre iguais, com superiores, com estranhos, na família)", "O tratamento diz quem respeita, teme ou despreza quem — em uma palavra.", true),
      Q("saudacoes", "Como as pessoas se cumprimentam, agradecem e se despedem? (palavras e gestos)", "Pequenos rituais de fala dão textura às cenas.", false),
      Q("epitetos", "Como surgem apelidos, alcunhas e epítetos? (ex.: o Cego, a Rainha Cinza)", "Epítetos fixam personagens na memória do leitor.", false),
      Q("nomes_cidades", "Como se chamam as cidades, regiões e países? (como os nomes se formam, exemplos, e como cada povo chama a terra do outro)", "Topônimos coerentes dão unidade ao mapa; nomes dados pelo inimigo revelam preconceitos.", true),
      Q("nomes_lugares", "Como se chamam ruas, bairros, tavernas, rios, montanhas e outros lugares do dia a dia?", "Lugares pequenos com nomes próprios fazem o mundo parecer habitado.", false),
      Q("nomes_instituicoes", "Como se chamam instituições, ordens, guildas, exércitos e facções?", "Nomes de grupos carregam ideologia e história.", false),
      Q("magia_nome", "Como se chama o poder do mundo (magia, sobrenatural ou tecnologia extraordinária), quem o usa e o que ele faz? (se o mundo não tem nada disso, responda \"não se aplica\")", "Um vocabulário próprio para o poder evita termos genéricos como \"feitiço\" e \"mago\".", true),
      Q("magia_narrativa", "Como a magia (ou o extraordinário) deve aparecer no texto? (o que o leitor vê, ouve e sente; descrição poética ou técnica; explicada ou misteriosa; o que o narrador nunca faz ao mostrá-la)", "Define o tom de cada cena de poder e impede explicações com cara de manual.", true),
      Q("lingua_antiga", "Existe uma língua antiga, sagrada ou da magia? Quem ainda a entende e quando ela aparece?", "Uma língua perdida é ótima para profecias, segredos e revelações.", false),
      Q("fe_fala", "Como a fé aparece na fala? (juramentos, preces, pragas, expressões como \"pelos deuses\")", "Exclamações do mundo substituem as do nosso e mantêm a imersão.", false),
      Q("glossario", "Quais palavras próprias do mundo o leitor vai encontrar? (5 a 10 termos com significado)", "Um glossário pequeno e bem usado vale mais que um dicionário inventado.", true),
      Q("apresentar_termos", "Como apresentar ao leitor os termos inventados? (só pelo contexto, explicação curta na primeira vez, glossário no fim)", "Evita o leitor perdido e o narrador que para tudo para explicar.", false),
      Q("narrador_lexico", "Que vocabulário o narrador usa? (moderno, levemente arcaico, regional, técnico; quantas palavras inventadas por página)", "Mantém a voz do narrador igual em todos os capítulos e em todos os agentes.", true),
      Q("girias", "Que gírias, xingamentos e expressões o povo usa?", "Expressões locais dão vida ao diálogo sem palavrões do nosso mundo.", false),
      Q("registro", "Como a fala muda por classe, região ou grupo?", "Registro diferencia personagens de origens distintas.", false),
      Q("proverbios", "Que provérbios e ditados o povo repete?", "Um ditado bem colocado resume a mentalidade de uma cultura.", false),
      Q("escrita", "Como é a escrita? (alfabeto, quem sabe ler, cartas, documentos, livros)", "Quem lê e escreve controla a informação — e a trama.", false),
      Q("medidas", "Como se mede o tempo, a distância e o dinheiro? (calendário, horas, moedas)", "Calendário e medidas próprios aprofundam a imersão.", false),
      Q("evitar", "Que palavras do nosso mundo NÃO podem aparecer? (anacronismos, termos modernos, nomes de unidades)", "Proibir anacronismos protege a imersão — vira regra para os agentes.", true),
    ] },
  { key: "personagens", title: "Personagens", followups: { rapido: 2, completo: 6 },
    intro: "O elenco, papel por papel: o que cada um quer, do que precisa, como fala e como muda.",
    questions: [], // montado a partir de CHAR_ROLES + elenco extra
  },
  { key: "storyline", title: "Storyline", followups: { rapido: 1, completo: 4 },
    intro: "Escolha a estrutura e responda o que acontece em cada momento dela.",
    questions: [
      Q("subtrama_b", "Qual a subtrama principal (a história B)?", "A história B costuma carregar o tema e dar respiro à trama principal.", true),
      Q("subtrama_c", "Existe uma terceira linha (história C)? Qual?", "Mais linhas enriquecem, mas cobram espaço — decida com intenção.", false),
      Q("reviravolta", "Qual a maior reviravolta do livro?", "Uma boa reviravolta é plantada cedo e muda o sentido do que veio antes.", true),
      Q("climax", "Como é o confronto final?", "O clímax deve testar o protagonista exatamente na sua falha.", true),
      Q("custo_vitoria", "O que o protagonista perde para vencer?", "Vitórias sem custo parecem baratas.", false),
      Q("ultima_imagem", "Qual a última imagem do livro?", "A imagem final espelha a inicial e mostra a mudança.", false),
    ] },
];

// ── estruturas narrativas ──
export interface Beat { key: string; name: string; desc: string; pct: number; tension: number; }
export interface Structure { key: string; name: string; summary: string; bestFor: string; beats: Beat[]; }
const B = (key: string, name: string, desc: string, pct: number, tension: number): Beat => ({ key, name, desc, pct, tension });

export const STRUCTURES: Structure[] = [
  { key: "three_act", name: "3 Atos", summary: "Começo, meio e fim separados por duas grandes viradas.", bestFor: "qualquer gênero; o esqueleto mais flexível",
    beats: [
      B("setup", "Apresentação", "O mundo comum, o protagonista e o que falta na vida dele.", 0.03, 0.15),
      B("incidente", "Incidente incitante", "O acontecimento que quebra a rotina.", 0.12, 0.35),
      B("virada1", "Primeira virada", "O protagonista se compromete e não há volta.", 0.25, 0.45),
      B("confronto", "Confronto", "Tentativas, aliados, inimigos; as coisas ficam mais difíceis.", 0.4, 0.55),
      B("meio", "Ponto médio", "Uma revelação ou vitória falsa muda o jogo.", 0.5, 0.65),
      B("virada2", "Segunda virada / crise", "Tudo dá errado; o protagonista precisa mudar para seguir.", 0.75, 0.5),
      B("climax", "Clímax", "O confronto decisivo.", 0.9, 1),
      B("resolucao", "Resolução", "O novo normal e o preço pago.", 0.98, 0.25),
    ] },
  { key: "save_the_cat", name: "Save the Cat", summary: "15 batidas com posição definida no livro (Blake Snyder, adaptado para romance).", bestFor: "ritmo comercial: thriller, romance, YA, aventura",
    beats: [
      B("imagem_inicial", "Imagem inicial", "Um retrato do protagonista e do mundo antes da mudança.", 0.01, 0.1),
      B("tema_dito", "Tema apresentado", "Alguém diz (sem saber) a lição que o protagonista vai aprender.", 0.05, 0.15),
      B("preparacao", "Preparação", "Vida, falhas, desejos e o que está errado.", 0.08, 0.2),
      B("catalisador", "Catalisador", "O acontecimento que muda tudo.", 0.1, 0.4),
      B("debate", "Debate", "Dúvida: ir ou não ir?", 0.15, 0.35),
      B("entrada2", "Entrada no segundo ato", "A escolha ativa de entrar no mundo novo.", 0.2, 0.45),
      B("historia_b", "História B", "Um personagem ou relação que carrega o tema.", 0.22, 0.4),
      B("diversao", "Diversão e jogos", "A promessa da premissa: o que o leitor veio ver.", 0.35, 0.5),
      B("meio", "Ponto médio", "Vitória falsa ou derrota falsa; as apostas sobem.", 0.5, 0.7),
      B("cerco", "Os maus se aproximam", "Pressão externa e rachaduras internas.", 0.62, 0.6),
      B("tudo_perdido", "Tudo está perdido", "O fundo do poço; algo ou alguém morre (literal ou simbolicamente).", 0.75, 0.3),
      B("noite_escura", "Noite escura da alma", "O protagonista encara a mentira em que acreditava.", 0.78, 0.25),
      B("entrada3", "Entrada no terceiro ato", "A solução nasce da junção da trama A com a B.", 0.8, 0.55),
      B("final", "Final", "O plano, a execução, a virada e a vitória (ou derrota) com custo.", 0.9, 1),
      B("imagem_final", "Imagem final", "O espelho da imagem inicial, mostrando a mudança.", 0.99, 0.2),
    ] },
  { key: "hero_journey", name: "Jornada do Herói", summary: "12 etapas de partida, provação e retorno (Campbell/Vogler).", bestFor: "fantasia, aventura, épicos, histórias de transformação",
    beats: [
      B("mundo_comum", "Mundo comum", "A vida do herói antes da aventura.", 0.02, 0.1),
      B("chamado", "Chamado à aventura", "Um problema ou convite surge.", 0.08, 0.3),
      B("recusa", "Recusa do chamado", "Medo ou obrigação fazem o herói hesitar.", 0.12, 0.25),
      B("mentor", "Encontro com o mentor", "Alguém dá conselho, treino ou um objeto.", 0.17, 0.3),
      B("limiar", "Travessia do limiar", "O herói entra no mundo especial.", 0.25, 0.45),
      B("provas", "Provas, aliados e inimigos", "Aprende as regras do mundo novo.", 0.37, 0.5),
      B("aproximacao", "Aproximação da caverna", "Preparação para o maior perigo.", 0.47, 0.6),
      B("provacao", "Provação", "Confronto com a morte ou o maior medo.", 0.55, 0.8),
      B("recompensa", "Recompensa", "O herói conquista o que buscava.", 0.62, 0.55),
      B("volta", "Caminho de volta", "As consequências o perseguem.", 0.75, 0.65),
      B("ressurreicao", "Ressurreição", "O teste final, que exige tudo o que aprendeu.", 0.9, 1),
      B("elixir", "Retorno com o elixir", "Volta transformado, trazendo algo para o mundo comum.", 0.98, 0.2),
    ] },
  { key: "freytag", name: "Pirâmide de Freytag", summary: "5 partes: subida até o clímax no meio e descida até o desfecho.", bestFor: "tragédia, drama, histórias com queda",
    beats: [
      B("exposicao", "Exposição", "Personagens, mundo e conflito apresentados.", 0.08, 0.15),
      B("ascendente", "Ação ascendente", "Complicações crescentes.", 0.3, 0.55),
      B("climax", "Clímax", "O ponto de virada máximo, no centro da história.", 0.5, 1),
      B("descendente", "Ação descendente", "As consequências se desenrolam.", 0.72, 0.6),
      B("desfecho", "Desfecho (catástrofe ou resolução)", "O destino final dos personagens.", 0.95, 0.25),
    ] },
  { key: "story_circle", name: "Story Circle (Dan Harmon)", summary: "8 passos em círculo: querer, pagar o preço e mudar.", bestFor: "histórias focadas em personagem; também séries e episódios",
    beats: [
      B("voce", "1. Zona de conforto", "Um personagem no seu mundo conhecido.", 0.02, 0.1),
      B("precisa", "2. Precisa de algo", "Mas ele quer alguma coisa.", 0.12, 0.3),
      B("vai", "3. Vai", "Entra numa situação desconhecida.", 0.25, 0.45),
      B("busca", "4. Busca", "Adapta-se, sofre, aprende.", 0.4, 0.6),
      B("encontra", "5. Encontra", "Consegue o que queria.", 0.5, 0.75),
      B("paga", "6. Paga o preço", "O custo pesado do que conseguiu.", 0.65, 0.85),
      B("volta", "7. Volta", "Retorna à situação conhecida.", 0.85, 0.5),
      B("muda", "8. Mudou", "Transformado pela jornada.", 0.98, 0.2),
    ] },
  { key: "fichtean", name: "Curva Fichteana", summary: "Começa em crise e emenda crises cada vez maiores até o clímax.", bestFor: "thriller, suspense, mistério, terror",
    beats: [
      B("crise_inicial", "Crise de abertura", "O livro começa no meio de um problema, sem longa apresentação.", 0.03, 0.45),
      B("crise1", "Primeira crise", "Um obstáculo resolvido que abre outro pior.", 0.2, 0.55),
      B("crise2", "Segunda crise", "As apostas sobem; o passado é revelado aos poucos.", 0.38, 0.65),
      B("crise3", "Terceira crise", "Aliados falham, segredos explodem.", 0.55, 0.75),
      B("crise4", "Quarta crise", "Tudo converge; parece impossível.", 0.72, 0.85),
      B("climax", "Clímax", "O pico de tensão.", 0.88, 1),
      B("queda", "Ação descendente", "Respiro curto e as consequências.", 0.97, 0.3),
    ] },
  { key: "murphy24", name: "24 capítulos (Derek Murphy)", summary: "Um capítulo por batida, em 4 quartos de 6 capítulos (adaptado).", bestFor: "quem quer o esqueleto de capítulos pronto; fantasia e aventura",
    beats: [
      B("c1", "1. Mundo comum", "Abertura com o protagonista em ação no seu mundo.", 0.02, 0.15),
      B("c2", "2. Incidente", "Algo estranho acontece.", 0.06, 0.3),
      B("c3", "3. Reação", "Ele tenta ignorar ou resolver do jeito antigo.", 0.1, 0.3),
      B("c4", "4. Pressão", "O problema cresce; surge ajuda ou informação.", 0.15, 0.35),
      B("c5", "5. Decisão", "Ele decide agir.", 0.19, 0.4),
      B("c6", "6. Primeira virada", "Entra no mundo novo; não há volta.", 0.23, 0.45),
      B("c7", "7. Mundo novo", "Descobertas e encantamento.", 0.27, 0.45),
      B("c8", "8. Aliados e inimigos", "Laços e rivalidades se formam.", 0.31, 0.5),
      B("c9", "9. Primeiros testes", "Pequenas vitórias e derrotas.", 0.35, 0.5),
      B("c10", "10. Primeiro aperto", "O antagonista mostra força.", 0.4, 0.6),
      B("c11", "11. Preparação", "Plano para enfrentar o problema maior.", 0.44, 0.55),
      B("c12", "12. Ponto médio", "Revelação que muda o objetivo.", 0.5, 0.7),
      B("c13", "13. Reação ao meio", "Lidar com a nova verdade.", 0.54, 0.6),
      B("c14", "14. O cerco se fecha", "O antagonista avança.", 0.58, 0.65),
      B("c15", "15. Segundo aperto", "Uma perda importante.", 0.63, 0.7),
      B("c16", "16. Planos falham", "O que funcionava para de funcionar.", 0.67, 0.6),
      B("c17", "17. Tudo perdido", "O pior momento.", 0.71, 0.35),
      B("c18", "18. Noite escura", "Reflexão e confronto com a falha.", 0.75, 0.25),
      B("c19", "19. Epifania", "Entende o que precisava.", 0.79, 0.45),
      B("c20", "20. Reunir forças", "Aliados voltam, novo plano.", 0.83, 0.55),
      B("c21", "21. Ataque", "Avanço contra o antagonista.", 0.87, 0.75),
      B("c22", "22. Clímax", "O confronto decisivo.", 0.91, 1),
      B("c23", "23. Última virada", "Uma surpresa final.", 0.95, 0.8),
      B("c24", "24. Novo normal", "O mundo depois.", 0.99, 0.2),
    ] },
  { key: "story_clock", name: "Story Clock", summary: "A história como um relógio de 12 horas: cada hora espelha a oposta (1↔7, 3↔9…).", bestFor: "histórias com espelhamentos e simetria; romances literários e de gênero",
    beats: [
      B("h12", "12h — Abertura", "O mundo e o protagonista; o que precisa mudar.", 0.01, 0.15),
      B("h1", "1h — Primeiro sinal", "O desequilíbrio aparece (espelha as 7h).", 0.08, 0.3),
      B("h2", "2h — Resistência", "O protagonista resiste à mudança (espelha as 8h).", 0.17, 0.35),
      B("h3", "3h — Primeira porta", "Entrada sem volta na história (espelha as 9h).", 0.25, 0.45),
      B("h4", "4h — Novas regras", "Aprende como o mundo novo funciona (espelha as 10h).", 0.33, 0.5),
      B("h5", "5h — Aproximação", "Avança rumo ao centro (espelha as 11h).", 0.42, 0.6),
      B("h6", "6h — Ponto médio", "O reflexo da abertura: a verdade vista de outro ângulo.", 0.5, 0.75),
      B("h7", "7h — Consequências", "O preço do ponto médio (espelha a 1h).", 0.58, 0.65),
      B("h8", "8h — Queda", "As defesas desmoronam (espelha as 2h).", 0.67, 0.5),
      B("h9", "9h — Segunda porta", "A crise que força a decisão final (espelha as 3h).", 0.75, 0.35),
      B("h10", "10h — Escolha", "O protagonista escolhe quem vai ser (espelha as 4h).", 0.83, 0.6),
      B("h11", "11h — Clímax", "O confronto decisivo (espelha as 5h).", 0.92, 1),
      B("h12b", "12h — Fechamento", "O círculo se fecha: a abertura revisitada e transformada.", 0.99, 0.2),
    ] },
];
export const STRUCTURE_BY_KEY = new Map(STRUCTURES.map((s) => [s.key, s]));

export const STAGE_ORDER = ["semente", "premissa", "mundo", "linguistica", "personagens", "storyline", "esqueleto", "consultor"] as const;
export const STAGE_TITLES: Record<string, string> = {
  semente: "Semente", premissa: "Premissa e tema", mundo: "Mundo", linguistica: "Linguística e nomenclatura",
  personagens: "Personagens", storyline: "Storyline", esqueleto: "Esqueleto de capítulos", consultor: "Consultor",
};

/** Perguntas de uma etapa, conforme o modo (rápido/completo), o elenco extra e a estrutura escolhida. */
export function stageQuestions(stage: string, depth: "rapido" | "completo", extraCast: string[] = [], structureKey?: string | null): FQuestion[] {
  const pick = (qs: FQuestion[]) => (depth === "completo" ? qs : qs.filter((q) => q.quick));
  if (stage === "personagens") {
    const qs: FQuestion[] = [];
    for (const r of CHAR_ROLES) {
      if (depth === "rapido" && !r.quick) continue;
      qs.push(...pick(charQuestions(r.key, r.label, r.quick)).map((q) => ({ ...q, q: `[${r.label}] ${q.q}` })));
    }
    extraCast.forEach((label, i) => {
      qs.push(...charQuestions(`extra${i + 1}`, label, true).filter((q) => q.quick || depth === "completo").map((q) => ({ ...q, q: `[${label}] ${q.q}` })));
    });
    return qs;
  }
  if (stage === "storyline") {
    const s = structureKey ? STRUCTURE_BY_KEY.get(structureKey) : undefined;
    const beatQs: FQuestion[] = s ? s.beats.map((b) => ({ key: `beat.${s.key}.${b.key}`, q: `${b.name}: ${b.desc} O que acontece neste momento da sua história?`, why: `Momento da estrutura "${s.name}" (por volta de ${Math.round(b.pct * 100)}% do livro).`, quick: true, type: "choice" as const })) : [];
    return [...beatQs, ...pick(STAGES.find((x) => x.key === "storyline")!.questions)];
  }
  const st = STAGES.find((x) => x.key === stage);
  return st ? pick(st.questions) : [];
}
