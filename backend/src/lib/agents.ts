// Catálogo dos agentes de IA do Loregrid e dos modelos padrão de cada um (via OpenRouter).
// O que o autor muda por mundo fica em agent_settings; aqui só vivem os padrões.
// Preços: US$ por 1M de tokens (entrada / saída), OpenRouter, dez/2026.

export interface ModelInfo { id: string; label: string; vendor: string; price: [number, number]; note?: string; }

export const MODELS: Record<string, ModelInfo> = {
  "moonshotai/kimi-k3.1-pro": { id: "moonshotai/kimi-k3.1-pro", label: "Kimi K3.1 Pro", vendor: "Moonshot", price: [0.21, 8.1], note: "2º no EQ-Bench Creative Writing; em teste" },
  "anthropic/claude-fable-5.2": { id: "anthropic/claude-fable-5.2", label: "Claude Fable 5.2", vendor: "Anthropic", price: [8, 40], note: "1º na votação de escrita criativa (Arena)" },
  "anthropic/claude-opus-5.5": { id: "anthropic/claude-opus-5.5", label: "Claude Opus 5.5", vendor: "Anthropic", price: [4, 20], note: "prosa de alto nível, ótimo em capítulos longos" },
  "anthropic/claude-sonnet-5.5": { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5", vendor: "Anthropic", price: [2, 10], note: "bom para a maior parte da ficção" },
  "anthropic/claude-haiku-5.5": { id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5", vendor: "Anthropic", price: [0.1, 0.5], note: "rápido e barato" },
  "google/gemini-4-neon": { id: "google/gemini-4-neon", label: "Gemini 4 Neon", vendor: "Google", price: [3, 15], note: "raciocínio forte, contexto de 1M" },
  "google/gemini-4-carbon": { id: "google/gemini-4-carbon", label: "Gemini 4 Carbon", vendor: "Google", price: [4, 20], note: "bom em diálogo e calor de cena" },
  "google/gemini-4-hydrogen": { id: "google/gemini-4-hydrogen", label: "Gemini 4 Hydrogen", vendor: "Google", price: [1.5, 7.5], note: "forte e barato, contexto de 1M" },
  "openai/gpt-6.2-sol": { id: "openai/gpt-6.2-sol", label: "GPT-6.2 Sol", vendor: "OpenAI", price: [2, 10], note: "estrutura e trama" },
  "openai/gpt-6.3-astra": { id: "openai/gpt-6.3-astra", label: "GPT-6.3 Astra", vendor: "OpenAI", price: [8, 40] },
  "deepseek/deepseek-v4.1-flash-1214": { id: "deepseek/deepseek-v4.1-flash-1214", label: "DeepSeek V4.1 Flash", vendor: "DeepSeek", price: [0.03, 0.6], note: "o mais capaz da faixa barata" },
};

export type AgentGroup = "escrita" | "revisao" | "memoria" | "criacao";

export interface AgentDef {
  key: string;
  name: string;
  group: AgentGroup;
  description: string;
  model: string;
  fallback?: string;
  temperature: number;
  presets?: string[];       // atalhos de troca rápida na interface
  phase: number;            // fase do roadmap em que o agente entra em operação
}

export const AGENTS: AgentDef[] = [
  { key: "writer", name: "Escritor", group: "escrita", phase: 4, temperature: 0.85,
    description: "Escreve o rascunho do próximo capítulo a partir do briefing, do plano de cenas e da bíblia do mundo.",
    model: "moonshotai/kimi-k3.1-pro", fallback: "anthropic/claude-opus-5.5",
    presets: ["moonshotai/kimi-k3.1-pro", "anthropic/claude-fable-5.2", "anthropic/claude-opus-5.5", "anthropic/claude-sonnet-5.5"] },
  { key: "selection", name: "IA na seleção", group: "escrita", phase: 2, temperature: 0.7,
    description: "Reescreve, expande, encurta ou gera alternativas do trecho selecionado no editor.",
    model: "anthropic/claude-opus-5.5", fallback: "anthropic/claude-sonnet-5.5" },
  { key: "planner", name: "Planejador", group: "escrita", phase: 4, temperature: 0.6,
    description: "Monta a sequência de cenas do capítulo, ganchos e pontas soltas a retomar.",
    model: "openai/gpt-6.2-sol", fallback: "anthropic/claude-sonnet-5.5" },
  { key: "chief_editor", name: "Editor-chefe", group: "escrita", phase: 4, temperature: 0.5,
    description: "Junta as observações dos revisores e reescreve o capítulo mantendo a sua voz.",
    model: "anthropic/claude-opus-5.5", fallback: "anthropic/claude-sonnet-5.5" },

  { key: "continuity", name: "Continuidade", group: "revisao", phase: 3, temperature: 0.2,
    description: "Contradições com a bíblia: quem está vivo, idades, lugares, linha do tempo, quem sabe o quê.",
    model: "google/gemini-4-neon", fallback: "anthropic/claude-opus-5.5" },
  { key: "world_rules", name: "Regras do mundo", group: "revisao", phase: 3, temperature: 0.2,
    description: "Magia, tecnologia e política seguindo as fichas (custos, limites, hierarquias).",
    model: "google/gemini-4-neon", fallback: "anthropic/claude-opus-5.5" },
  { key: "dialogue", name: "Diálogo", group: "revisao", phase: 3, temperature: 0.4,
    description: "Voz de cada personagem coerente com a ficha, naturalidade, tags de fala, despejo de informação.",
    model: "google/gemini-4-carbon", fallback: "anthropic/claude-sonnet-5.5" },
  { key: "prose", name: "Prosa e estilo", group: "revisao", phase: 3, temperature: 0.4,
    description: "Ritmo, clichês, advérbios, voz, ponto de vista e tempo verbal — seguindo o Guia de Estilo.",
    model: "anthropic/claude-opus-5.5", fallback: "anthropic/claude-sonnet-5.5" },
  { key: "structure", name: "Estrutura e ritmo", group: "revisao", phase: 3, temperature: 0.4,
    description: "Objetivo, conflito e virada de cada cena; tensão ao longo do capítulo; ganchos.",
    model: "openai/gpt-6.2-sol", fallback: "anthropic/claude-sonnet-5.5" },
  { key: "grammar", name: "Gramática", group: "revisao", phase: 3, temperature: 0.1,
    description: "Ortografia, concordância, regência e pontuação do português.",
    model: "anthropic/claude-sonnet-5.5", fallback: "anthropic/claude-haiku-5.5" },
  { key: "repetition", name: "Repetição", group: "revisao", phase: 3, temperature: 0.1,
    description: "Palavras, frases e aberturas repetidas, e vícios típicos de texto de IA. A contagem é automática; a IA só classifica.",
    model: "anthropic/claude-haiku-5.5", fallback: "deepseek/deepseek-v4.1-flash-1214" },
  { key: "critic", name: "Leitor crítico", group: "revisao", phase: 5, temperature: 0.6,
    description: "Lê como um leitor experiente do gênero: onde cansou, onde ficou confuso, onde foi clichê, onde faltou emoção, o melhor momento e se leria o próximo capítulo. Não reescreve.",
    model: "anthropic/claude-sonnet-5.5", fallback: "google/gemini-4-carbon",
    presets: ["anthropic/claude-sonnet-5.5", "google/gemini-4-carbon", "anthropic/claude-opus-5.5", "moonshotai/kimi-k3.1-pro"] },
  { key: "analyst", name: "Análise das notas", group: "revisao", phase: 5, temperature: 0.6,
    description: "Lê as notas que você deixa em trechos do capítulo (\"Analisar com IA\"), entende o problema no contexto do livro e propõe de 1 a 3 soluções, cada uma pronta para aplicar no texto.",
    model: "anthropic/claude-sonnet-5.5", fallback: "anthropic/claude-opus-5.5",
    presets: ["anthropic/claude-sonnet-5.5", "anthropic/claude-opus-5.5", "moonshotai/kimi-k3.1-pro", "google/gemini-4-hydrogen"] },
  { key: "learner", name: "Regras aprendidas", group: "escrita", phase: 5, temperature: 0.3,
    description: "Estuda as correções que você faz no texto da IA (e as que você escreve) e propõe regras com escopo e exemplo errado/certo, que os agentes passam a seguir.",
    model: "anthropic/claude-sonnet-5.5", fallback: "anthropic/claude-haiku-5.5",
    presets: ["anthropic/claude-sonnet-5.5", "anthropic/claude-opus-5.5", "anthropic/claude-haiku-5.5"] },

  { key: "archivist", name: "Arquivista", group: "memoria", phase: 4, temperature: 0.1,
    description: "Depois que você aprova um capítulo, propõe fichas novas, eventos na linha do tempo e o estado dos personagens.",
    model: "deepseek/deepseek-v4.1-flash-1214", fallback: "anthropic/claude-haiku-5.5" },
  { key: "summarizer", name: "Memória da história", group: "memoria", phase: 4, temperature: 0.1,
    description: "Resume cada capítulo e mantém o 'estado atual' de cada personagem para os outros agentes.",
    model: "deepseek/deepseek-v4.1-flash-1214", fallback: "anthropic/claude-haiku-5.5" },
  // ── Criação com o Condutor (criar do zero) ──
  { key: "conductor", name: "Condutor", group: "criacao", phase: 5, temperature: 0.7,
    description: "O único que conversa com você na criação: faz uma pergunta por vez, com opções, consequências e recomendação, e grava na bíblia só o que você decide.",
    model: "anthropic/claude-sonnet-5.5", fallback: "anthropic/claude-opus-5.5",
    presets: ["anthropic/claude-sonnet-5.5", "anthropic/claude-opus-5.5", "google/gemini-4-carbon", "openai/gpt-6.2-sol"] },
  { key: "guardian", name: "Guardião", group: "criacao", phase: 5, temperature: 0.3,
    description: "Guarda a bíblia: ao aprovar uma fase, transforma o que foi decidido em fichas, relações e blocos do Guia de Estilo.",
    model: "anthropic/claude-sonnet-5.5", fallback: "google/gemini-4-hydrogen",
    presets: ["anthropic/claude-sonnet-5.5", "anthropic/claude-opus-5.5", "google/gemini-4-hydrogen"] },
  { key: "linguist", name: "Linguista", group: "criacao", phase: 5, temperature: 0.9,
    description: "Sugere nomes de pessoas, lugares e termos que seguem as regras de nomenclatura do mundo e não se parecem com os já usados.",
    model: "anthropic/claude-haiku-5.5", fallback: "anthropic/claude-sonnet-5.5",
    presets: ["anthropic/claude-haiku-5.5", "anthropic/claude-sonnet-5.5", "google/gemini-4-hydrogen"] },
  { key: "architect", name: "Arquiteto", group: "criacao", phase: 5, temperature: 0.5,
    description: "Cuida da estrutura em camadas: o arco do livro, a lista de capítulos (com segredos e promessas) e o roteiro completo de cada cena, que o Escritor segue à risca.",
    model: "openai/gpt-6.2-sol", fallback: "anthropic/claude-opus-5.5",
    presets: ["openai/gpt-6.2-sol", "anthropic/claude-opus-5.5", "anthropic/claude-sonnet-5.5", "google/gemini-4-neon"] },
  { key: "casting", name: "Diretor de elenco", group: "criacao", phase: 5, temperature: 0.8,
    description: "Procura buracos no elenco e sugere personagens já completos (ficha, voz, arco), dizendo em que capítulos e cenas cada um aparece.",
    model: "anthropic/claude-opus-5.5", fallback: "anthropic/claude-sonnet-5.5",
    presets: ["anthropic/claude-opus-5.5", "anthropic/claude-sonnet-5.5", "google/gemini-4-carbon"] },
];

export const AGENT_BY_KEY = new Map(AGENTS.map((a) => [a.key, a]));
