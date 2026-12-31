// Próximo capítulo: Memória da história → Planejador → Escritor (cena a cena) → revisores → Editor-chefe,
// e depois da aprovação o Arquivista. Cada etapa roda em segundo plano e grava o andamento em chapter_jobs.
import { sql } from "../db/raw";
import { agentConfig, authorBlock, runAgent, type AgentConfig } from "./agentRunner";
import { citedEntries, entityBrief, FULL_ENTRY_NOTE, ruleEntries, sceneEntries, sceneGuides } from "./storyContext";
import { beatLine, normalizeBrief, sceneBriefText, type SceneBrief } from "./outline";
import { chapterEdges, chapterScript, continuityFor, type ChapterEdges, promisesText, secretsForScene, secretsText, statesBefore } from "./outlineJobs";
import { MODELS } from "./agents";
import { activeBanned, scanBanned } from "./voice";
import { runJsonAgent } from "./jsonAgent";
import {
  buildPrompt, opensWithSpeech, CHARS_MAX, ENTRY_MAX, reviewEntryIds, RULES_MAX, parseComments, anchorQuote, normMap, SEVERITY, REVIEW_AGENTS, type ReviewAgent, type ReviewContext,
} from "./review";

// ───────────────────────── tipos ─────────────────────────

export interface Brief {
  title?: string; goal: string; words: number; povEntryId?: string | null; povTitle?: string | null;
  notes?: string; reviewers: ReviewAgent[]; outlineChapterId?: string | null;
  /** "Reescrever com estas anotações": o rascunho anterior (por cena) e o que os revisores apontaram nele. */
  rewrite?: { scenes: string[]; items: ReviewItem[] } | null;
  /** O que o Escritor deixou sem definir (fatos do mundo que não estavam nas fichas). */
  emAberto?: string[];
  /** Separação das anotações que dependem de uma decisão do autor, antes de reescrever. */
  rewriteCheck?: { status: "running" | "done" | "failed"; decisoes?: Decisao[]; error?: string; at?: string } | null;
}
export interface Decisao { anotacoes: number[]; pergunta: string; por_que: string; opcoes: string[]; onde: string; }

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** As anotações que tocam a cena i (pelo trecho citado) e as gerais (sem trecho, ou com trecho que não aparece em nenhuma cena). */
export function rewriteFor(rw: NonNullable<Brief["rewrite"]>, i: number) {
  const scenes = rw.scenes.map(fold);
  const where = (it: ReviewItem) => { const q = it.quote ? fold(it.quote).slice(0, 120) : ""; return q.length >= 8 ? scenes.findIndex((s) => s.includes(q)) : -1; };
  const mine = rw.items.filter((it) => where(it) === i);
  const general = rw.items.filter((it) => where(it) === -1);
  return { previous: rw.scenes[i] ?? "", mine, general };
}
const itemLine = (it: ReviewItem) => `- [${it.agentLabel}${it.severity ? `, ${it.severity}` : ""}] ${it.quote ? `"${it.quote.slice(0, 300)}" — ` : ""}${it.message}${it.suggestion ? ` (sugestão: ${it.suggestion})` : ""}`;
export interface PlanScene {
  titulo: string; pov?: string; onde?: string; objetivo?: string; conflito?: string; virada?: string;
  batidas?: string[]; personagens?: string[]; palavras?: number;
  roteiro?: SceneBrief;   // roteiro completo da cena (quando o capítulo vem da Estrutura)
}
export interface Plan { titulo: string; logline: string; cenas: PlanScene[]; fios?: string[]; gancho?: string; }

interface Job {
  id: string; project_id: string; user_id: string | null; book_id: string; after_node_id: string | null;
  status: string; brief: Brief; plan: Plan | null; draft: string | null; final: string | null;
}

// ───────────────────────── texto ─────────────────────────

export const countWords = (t: string) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

function inline(s: string) {
  const out: { type: "text"; text: string; marks?: { type: string }[] }[] = [];
  let last = 0;
  for (const m of s.matchAll(/\*([^*\n]+)\*/g)) {
    if (m.index! > last) out.push({ type: "text", text: s.slice(last, m.index) });
    out.push({ type: "text", text: m[1], marks: [{ type: "italic" }] });
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push({ type: "text", text: s.slice(last) });
  return out.filter((n) => n.text);
}

/** Texto do Escritor/Editor → documento do editor (parágrafos, *itálico*, "* * *" vira separador de cena). */
export function proseToDoc(text: string) {
  const content: unknown[] = [];
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(?:\*\s*){3,}$|^(?:-\s*){3,}$|^(?:—\s*){3,}$|^#\s*$/.test(line)) { content.push({ type: "horizontalRule" }); continue; }
    const nodes = inline(line.replace(/^#{1,6}\s+/, "").replace(/\*\*([^*]+)\*\*/g, "$1"));
    if (nodes.length) content.push({ type: "paragraph", content: nodes });
  }
  return { type: "doc", content };
}
export const proseToPlain = (text: string) => text.replace(/\*([^*\n]+)\*/g, "$1").replace(/^\s*(?:\*\s*){3,}\s*$/gm, "").replace(/\n{3,}/g, "\n\n").trim();

/** Limpa a saída de um modelo de escrita: cercas, títulos e comentários antes/depois do texto. */
export function cleanProse(raw: string) {
  let t = raw.replace(/\r\n/g, "\n").trim();
  t = t.replace(/^```[a-z]*\n?/i, "").replace(/\n?```$/, "").trim();
  t = t.replace(/^(aqui est[áa]|segue|claro[,!]|cena \d+[^\n]*:)[^\n]*\n+/i, "").trim();
  t = t.replace(/^#{1,6}\s+[^\n]*\n+/, "").trim();          // título da cena
  return t;
}

function parseJson<T>(raw: string): T {
  let t = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  try { return JSON.parse(t) as T; } catch { throw new Error("a resposta da IA não veio em JSON válido"); }
}

export function normalizePlan(p: Partial<Plan>, words: number): Plan {
  const cenas = (Array.isArray(p.cenas) ? p.cenas : []).filter((c) => c && (c.titulo || c.objetivo)).slice(0, 10).map((c, i) => ({
    titulo: String(c.titulo ?? `Cena ${i + 1}`).slice(0, 160),
    pov: c.pov ? String(c.pov).slice(0, 120) : undefined,
    onde: c.onde ? String(c.onde).slice(0, 160) : undefined,
    objetivo: c.objetivo ? String(c.objetivo).slice(0, 1200) : undefined,
    conflito: c.conflito ? String(c.conflito).slice(0, 1200) : undefined,
    virada: c.virada ? String(c.virada).slice(0, 1200) : undefined,
    batidas: Array.isArray(c.batidas) ? c.batidas.map((b) => String(b).slice(0, 3500)).filter(Boolean).slice(0, 15) : [],
    personagens: Array.isArray(c.personagens) ? c.personagens.map((b) => String(b).slice(0, 120)).slice(0, 15) : [],
    palavras: Math.max(150, Math.min(6000, Math.round(Number(c.palavras) || 0) || 0)),
    ...(c.roteiro && typeof c.roteiro === "object" ? { roteiro: normalizeBrief(c.roteiro) } : {}),
  }));
  if (!cenas.length) throw new Error("o plano veio sem cenas");
  const sum = cenas.reduce((s, c) => s + (c.palavras || 0), 0);
  if (!sum || Math.abs(sum - words) > words * 0.35) {
    const each = Math.round(words / cenas.length);
    for (const c of cenas) c.palavras = each;
  }
  return {
    titulo: String(p.titulo ?? "").slice(0, 200), logline: String(p.logline ?? "").slice(0, 1500), cenas,
    fios: Array.isArray(p.fios) ? p.fios.map(String).slice(0, 12) : [], gancho: p.gancho ? String(p.gancho).slice(0, 800) : "",
  };
}

export function planToText(p: Plan) {
  const out = [`Título: ${p.titulo}`, `Em uma frase: ${p.logline}`];
  p.cenas.forEach((c, i) => {
    out.push(`\nCena ${i + 1} — ${c.titulo} (~${c.palavras} palavras)`);
    if (c.pov) out.push(`Ponto de vista: ${c.pov}`);
    if (c.onde) out.push(`Onde: ${c.onde}`);
    if (c.personagens?.length) out.push(`Personagens: ${c.personagens.join(", ")}`);
    if (c.objetivo) out.push(`Objetivo: ${c.objetivo}`);
    if (c.conflito) out.push(`Conflito: ${c.conflito}`);
    if (c.virada) out.push(`Virada: ${c.virada}`);
    if (c.batidas?.length) out.push("Batidas:\n" + c.batidas.map((b) => `- ${b}`).join("\n"));
  });
  if (p.fios?.length) out.push(`\nFios a retomar: ${p.fios.join("; ")}`);
  if (p.gancho) out.push(`Gancho final: ${p.gancho}`);
  return out.join("\n");
}

// ───────────────────────── contexto do livro ─────────────────────────

interface Bible {
  previous: string; tail: string; tailTitle: string; entities: string; rules: string; where: string;
  missingSummaries: { id: string; title: string; text: string }[]; chapterIndex: number;
  secrets?: string; states?: string;   // só o que envolve quem está em cena
  guides?: string;                     // instruções do autor para o tipo da cena (ex.: luta)
  edges?: ChapterEdges; openings: string;   // pontas do capítulo no roteiro; como abriram os últimos capítulos escritos
}

async function bookOrder(bookId: string) {
  const all = await sql`SELECT id, parent_id, position, kind::text AS kind, title, summary, body_text, word_count FROM manuscript_nodes WHERE book_id = ${bookId}`;
  type Row = (typeof all)[number];
  const kids = new Map<string | null, Row[]>();
  for (const r of all) { const k = (r.parent_id as string | null) ?? null; if (!kids.has(k)) kids.set(k, []); kids.get(k)!.push(r); }
  const order: Row[] = [];
  const walk = (p: string | null) => { for (const r of [...(kids.get(p) ?? [])].sort((a, b) => a.position - b.position)) { order.push(r); walk(r.id as string); } };
  walk(null);
  return order;
}

export async function buildBible(projectId: string, bookId: string, afterNodeId: string | null, extra: string, povTitle?: string | null): Promise<Bible> {
  const [book] = await sql`SELECT title FROM books WHERE id = ${bookId} AND project_id = ${projectId}`;
  if (!book) throw Object.assign(new Error("book_not_found"), { statusCode: 404 });
  const order = await bookOrder(bookId);
  let idx = afterNodeId ? order.findIndex((r) => r.id === afterNodeId) : order.length - 1;
  if (idx < 0) idx = order.length - 1;
  // inclui as cenas do capítulo escolhido (elas vêm logo depois dele na ordem)
  let end = idx;
  if (idx >= 0 && order[idx].kind !== "scene") { while (end + 1 < order.length && order[end + 1].parent_id === order[idx].id) end++; }
  const before = order.slice(0, end + 1);
  const story = before.filter((r) => r.kind !== "part");

  let previous = "";
  for (const r of [...story].reverse()) {
    const s = r.summary ? String(r.summary).trim() : (Number(r.word_count) > 50 ? "(sem resumo)" : "");
    if (!s) continue;
    const line = `- ${r.title}: ${s}`;
    if (previous.length + line.length > 10000) break;
    previous = line + (previous ? "\n" + previous : "");
  }
  const withText = story.filter((r) => Number(r.word_count) > 50);
  const last = withText[withText.length - 1];
  const openings = withText.filter((r) => r.kind === "chapter").slice(-4).map((r) => `- ${String(r.body_text ?? "").trim().replace(/\s+/g, " ").slice(0, 200)}…`).join("\n");
  const tail = last ? String(last.body_text ?? "").slice(-8000) : "";
  const recent = withText.slice(-2).map((r) => String(r.body_text ?? "").slice(-20000)).join("\n");

  // primeiro o que o capítulo pede; depois o que apareceu nos capítulos anteriores
  const pick = await sceneEntries(projectId, `${extra}\n${povTitle ?? ""}`, recent);
  const ids = pick.ids;
  if (povTitle) {
    const [pv] = await sql`SELECT id FROM entries WHERE project_id = ${projectId} AND lower(title) = lower(${povTitle}) LIMIT 1`;
    if (pv && !ids.includes(pv.id as string)) { ids.unshift(pv.id as string); pick.full.add(pv.id as string); }
  }
  const rules = await ruleEntries(projectId, ids);

  return {
    previous, openings, tail, tailTitle: last ? String(last.title) : "", chapterIndex: story.filter((r) => r.kind === "chapter").length,
    entities: await entityBrief(projectId, ids, ENTRY_MAX, pick.full),
    rules: await entityBrief(projectId, rules.ids, RULES_MAX, rules.full),
    where: `Livro: ${book.title}${afterNodeId && idx >= 0 ? ` · o novo capítulo entra depois de "${order[idx].title}"` : ""}`,
    missingSummaries: withText.filter((r) => !r.summary).slice(-12).map((r) => ({ id: r.id as string, title: String(r.title), text: String(r.body_text ?? "") })),
  };
}

/** Número do capítulo na história: o do Roteiro, se veio de lá; senão a posição no livro. */
async function chapterNumber(outlineChapterId: string | null | undefined, bible: Bible) {
  const [oc] = outlineChapterId ? await sql`SELECT number FROM outline_chapters WHERE id = ${outlineChapterId}` : [];
  return oc ? Number(oc.number) : bible.chapterIndex + 1;
}

/** Nomes de personagens (pelo título da ficha) num trecho do roteiro. */
async function castOf(projectId: string, text: string) {
  return (await citedEntries(projectId, text)).filter((c) => c.entry.type === "character").map((c) => c.entry.title);
}

/** O contexto de UMA cena: fichas completas de quem e do que está nela, regras, segredos e estado de quem está em cena. */
export async function sceneBible(projectId: string, bible: Bible, plan: Plan, i: number, chapter: number, povTitle?: string | null): Promise<Bible> {
  const c = plan.cenas[i], r = c.roteiro;
  const people = [...(c.personagens ?? []), ...(r?.presentes ?? []).map((p) => p.nome), c.pov, r?.pov, !c.pov && !r?.pov ? povTitle : ""].filter(Boolean).join("\n");
  const main = [people, c.onde, r?.local].filter(Boolean).join("\n");
  const text = [c.titulo, c.objetivo, c.conflito, c.virada, ...(c.batidas ?? []), r ? sceneBriefText(r) : ""].filter(Boolean).join("\n");
  const pick = await sceneEntries(projectId, main, text, `${plan.logline}\n${planToText(plan)}`);
  const rules = await ruleEntries(projectId, pick.ids);
  const cast = await castOf(projectId, people);
  const states = (await statesBefore(projectId, chapter)).split("\n").filter((l) => cast.some((n) => l.startsWith(`- ${n} (`))).join("\n");
  return {
    ...bible, states, guides: await sceneGuides(projectId, [{ n: i + 1, tipo: r?.tipo_cena }]), secrets: await secretsForScene(projectId, chapter, cast),
    entities: await entityBrief(projectId, pick.ids, ENTRY_MAX, pick.full),
    rules: await entityBrief(projectId, rules.ids, RULES_MAX, rules.full),
  };
}

// ───────────────────────── prompts ─────────────────────────

const PLAN_FORMAT = `Responda SOMENTE com JSON válido (sem Markdown), neste formato:
{"titulo":"…","logline":"o capítulo em uma ou duas frases","cenas":[{"titulo":"…","pov":"personagem","onde":"lugar","objetivo":"o que o personagem quer na cena","conflito":"o que impede","virada":"o que muda no fim da cena","batidas":["acontecimento 1","acontecimento 2"],"personagens":["…"],"palavras":800}],"fios":["ponta solta retomada"],"gancho":"como o capítulo termina puxando o próximo"}`;

function briefText(b: Brief) {
  return [
    `O que precisa acontecer: ${b.goal}`,
    b.title && `Título desejado: ${b.title}`,
    b.povTitle && `Ponto de vista principal: ${b.povTitle}`,
    `Tamanho: cerca de ${b.words} palavras`,
    b.notes && `Notas do autor (tom, restrições, detalhes): ${b.notes}`,
  ].filter(Boolean).join("\n");
}

export function plannerMessages(cfg: AgentConfig, bible: Bible, brief: Brief, prev?: { plan: Plan; instruction?: string }) {
  const system = [
    "Você é o PLANEJADOR de um romance em português do Brasil. Monte o plano do próximo capítulo a partir do briefing do autor, do que já aconteceu e das fichas do mundo.",
    "Regras: siga o briefing; respeite a continuidade (quem está onde, quem sabe o quê, feridas, objetos); retome pontas soltas que fazem sentido agora; " +
    `divida em 2 a 6 cenas (cerca de 600 a 1.500 palavras cada, somando ~${brief.words}); cada cena precisa mudar alguma coisa; ` +
    "termine com um gancho; não resolva arcos grandes que o autor não pediu; use personagens que já existem — se precisar de alguém novo, marque com \"(novo)\".",
    PLAN_FORMAT, authorBlock(cfg),
  ].filter(Boolean).join("\n\n");
  const user = [
    `## Briefing do autor\n${briefText(brief)}`,
    `## Onde estamos\n${bible.where}`,
    bible.previous && `## Resumo do livro até aqui (em ordem)\n${bible.previous}`,
    bible.tail && `## Final do capítulo anterior ("${bible.tailTitle}")\n…${bible.tail}`,
    bible.entities && `## Fichas do mundo\n${bible.entities}`,
    bible.rules && `## Regras do mundo\n${bible.rules}`,
    prev && `## Plano anterior\n${planToText(prev.plan)}`,
    prev && `## O autor pediu outro plano${prev.instruction ? `: ${prev.instruction}` : " (faça diferente do anterior)"}`,
  ].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

/** O que muda na primeira cena de um capítulo. */
function openingBlock(b: Bible) {
  return [
    "## Esta cena ABRE o capítulo",
    "- Há um corte entre o capítulo anterior e este. No primeiro parágrafo, o leitor precisa saber com quem está, onde e quanto tempo passou. Diga o tempo dentro da frase, na voz do ponto de vista, e não em legenda nem com número de capítulo.",
    "- Se passaram semanas ou meses, conte em poucas linhas o que aconteceu neles. Se a história volta no tempo ou acontece junto com o capítulo anterior, deixe isso claro logo no começo.",
    "- NÃO abra com fala: a primeira linha é narração. Uma ou duas frases podem vir antes da primeira batida do roteiro.",
    "- Não abra por hábito com o clima, com alguém acordando ou com alguém chegando.",
    b.edges?.start && `### Quando o capítulo começa\n${b.edges.start}`,
    b.edges?.prev && `### Como acaba o capítulo anterior, no roteiro\n${b.edges.prev}`,
    b.openings && `### Como abriram os últimos capítulos (abra de outro jeito)\n${b.openings}`,
  ].filter(Boolean).join("\n");
}
/** O que muda na última cena de um capítulo. */
function closingBlock(b: Bible) {
  return [
    "## Esta cena FECHA o capítulo",
    "- Acabe no gancho do roteiro, dentro da cena: um gesto, uma fala, um fato. Nada de frase bonita, moral, pergunta ao leitor ou resumo do que se aprendeu.",
    "- Pare assim que o gancho acontecer.",
    b.edges?.next && `### Como começa o próximo capítulo (só para você saber onde parar; não adiante nada)\n${b.edges.next}`,
  ].filter(Boolean).join("\n");
}

export function writerMessages(cfg: AgentConfig, bible: Bible, brief: Brief, plan: Plan, i: number, before: string) {
  const c = plan.cenas[i];
  const system = [
    "Você é o ESCRITOR de um romance em português do Brasil. Escreva UMA cena do capítulo, como prosa final de livro publicado.",
    "Regras: imite a voz, o ritmo, a pessoa narrativa e o tempo verbal do texto anterior; dramatize (cena, ação, diálogo, sensação) em vez de resumir; " +
    "diálogos com travessão (—) no padrão brasileiro; respeite as fichas e o que já aconteceu; não antecipe cenas seguintes; termine no gancho que o roteiro pede ou, se não houver gancho, no ponto da virada da cena.",
    "Mundo: quando uma regra entrar em cena (magia, tecnologia, dom de espécie), mostre o custo e os sinais descritos na ficha e não passe do limite. Nos lugares, use os sentidos da ficha (som, cheiro, textura, luz) — um ou dois detalhes por vez, nunca a lista inteira.",
    "Evite vícios de texto de IA: nada de \"respirou fundo\", \"o tempo pareceu parar\", \"um arrepio percorreu\", frases de efeito no fim de cada parágrafo, tríades de adjetivos, explicar o que a cena já mostrou.",
    "Formato: só o texto da cena, sem título, sem comentários, sem Markdown (pode usar *itálico* para pensamentos e ênfase). Parágrafos separados por linha em branco.",
    `Fatos do mundo: use só o que está nas fichas, nas regras, no roteiro e nas notas do autor. Se a cena (ou uma anotação a resolver) pedir um fato que não está definido — uma regra, um custo, um motivo, um objeto, uma tecnologia, um costume — NÃO invente: resolva com o que já existe (ação, reação, subtexto, silêncio) e, depois do texto da cena, numa linha só com ${OPEN_SEP}, liste um item por linha com o que ficou sem definição. Se nada ficou em aberto, não escreva essa linha.`,
    "Vocabulário: só palavras e objetos que existem no nível de tecnologia e na cultura deste mundo; nada de anacronismos (máquinas, unidades, expressões e objetos de outra época).",
    `Tamanho: cerca de ${c.palavras ?? Math.round(brief.words / plan.cenas.length)} palavras.`,
    authorBlock(cfg),
    bible.guides && `## Instruções do autor para este tipo de cena\nQuando disserem coisa diferente das regras gerais, valem estas. O que o roteiro desta cena pedir em "Regras de estilo que mais pesam aqui" vale mais ainda.\n\n${bible.guides}`,
  ].filter(Boolean).join("\n\n");
  const user = [
    bible.entities && `## Fichas do mundo\n${FULL_ENTRY_NOTE}\n\n${bible.entities}`,
    bible.rules && `## Regras do mundo\n${bible.rules}`,
    bible.previous && `## Resumo do livro até aqui\n${bible.previous.slice(-4000)}`,
    bible.states && `## Como cada um chega a este capítulo\n${bible.states}`,
    bible.secrets && `## Segredos de quem está em cena (para você não errar o que cada um sabe; a verdade não vai para o texto antes da hora)\n${bible.secrets}`,
    `## Plano do capítulo\n${planToText(plan)}`,
    c.roteiro && `## Roteiro completo desta cena (siga à risca: estado de entrada dos personagens, o que cada um sabe e não sabe, o que NÃO pode ser revelado, regras do mundo e tratamento)\n${sceneBriefText(c.roteiro)}`,
    brief.notes && `## Notas do autor\n${brief.notes}`,
    ...(() => {
      if (!brief.rewrite?.items?.length) return [];
      const r = rewriteFor(brief.rewrite, i);
      return [
        r.previous && `## Versão anterior desta cena (REESCREVA resolvendo os problemas abaixo; mantenha o que funcionava, mude o que for preciso)\n${r.previous.slice(0, 12000)}`,
        (r.mine.length || r.general.length) && `## O que os revisores apontaram na versão anterior — resolva TODOS os itens que tocam esta cena\n${[...r.mine, ...r.general.slice(0, 25)].map(itemLine).join("\n")}`,
      ];
    })(),
    before && (i === 0
      ? `## Final do capítulo anterior (já acabou: NÃO continue esta cena; serve para a voz e para saber de onde o leitor vem)\n…${before}`
      : `## Texto imediatamente anterior (continue daqui, sem repetir)\n…${before}`),
    i === 0 && openingBlock(bible),
    i === plan.cenas.length - 1 && closingBlock(bible),
    `## Escreva agora a cena ${i + 1} de ${plan.cenas.length}: "${c.titulo}"`,
  ].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

const NOTES_SEP = "=====NOTAS=====";
export const OPEN_SEP = "=====EM ABERTO=====";
/** Separa o texto da cena da lista do que o Escritor deixou em aberto. */
export function splitOpen(raw: string) {
  const i = raw.indexOf(OPEN_SEP);
  if (i < 0) return { text: raw, open: [] as string[] };
  const open = raw.slice(i + OPEN_SEP.length).split("\n").map((l) => l.replace(/^[\s\-*•\d.)]+/, "").trim()).filter((l) => l.length > 3).slice(0, 12);
  return { text: raw.slice(0, i).trim(), open };
}

export function editorMessages(cfg: AgentConfig, bible: Bible, brief: Brief, plan: Plan, draft: string, comments: ReviewItem[]) {
  const system = [
    "Você é o EDITOR-CHEFE de um romance em português do Brasil. Você recebe o rascunho de um capítulo e as observações de revisores especialistas.",
    "Produza a versão final: aplique as observações procedentes (continuidade e regras do mundo têm prioridade), melhore prosa e diálogos onde apontado, " +
    "corrija gramática, corte repetições e clichês. Ignore observações que você julgar erradas. Preserve a trama, a voz do autor, os acontecimentos do plano e o tamanho (±10%). Não acrescente acontecimentos. " +
    "O capítulo abre situando o leitor (com quem está, onde e quanto tempo passou), com narração e nunca com fala, e acaba no gancho: não acrescente frase de fecho.",
    bible.guides && `## Instruções do autor para tipos de cena\nAs cenas indicadas foram escritas nestes registros. Preserve o registro de cada bloco: não suavize, não uniformize e não enfeite. Corrija o que descumprir a instrução.\n\n${bible.guides}`,
    `Formato: primeiro o capítulo completo (sem título, sem Markdown, *itálico* permitido, "* * *" entre cenas, parágrafos separados por linha em branco). ` +
    `Depois, numa linha sozinha, ${NOTES_SEP} e de 3 a 8 tópicos curtos (começando com "- ") dizendo o que você mudou e o que ficou para o autor decidir.`,
    authorBlock(cfg),
  ].filter(Boolean).join("\n\n");
  const list = comments.slice(0, 80).map((c) => `- [${c.agentLabel} · ${c.severity}] "${(c.quote ?? "").slice(0, 160)}" → ${c.message}${c.suggestion ? ` (sugestão: ${c.suggestion.slice(0, 300)})` : ""}`).join("\n");
  const user = [
    `## Briefing\n${briefText(brief)}`,
    `## Plano\n${planToText(plan)}`,
    bible.entities && `## Fichas do mundo\n${FULL_ENTRY_NOTE}\n\n${bible.entities}`,
    bible.secrets && `## Segredos de quem está no capítulo (não entregue nada antes da hora)\n${bible.secrets}`,
    `## Observações dos revisores (${comments.length})\n${list || "(nenhuma)"}`,
    `## Rascunho\n${draft}`,
  ].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

export function splitEditor(raw: string) {
  const t = raw.replace(/\r\n/g, "\n");
  const i = t.indexOf(NOTES_SEP);
  const text = cleanProse(i >= 0 ? t.slice(0, i) : t);
  const notes = i >= 0 ? t.slice(i + NOTES_SEP.length).trim() : "";
  return { text, notes };
}

const SUMMARY_SYSTEM = "Você resume capítulos de romance para a memória da história. Em português do Brasil, escreva de 3 a 5 frases objetivas: o que acontece, quem participa, o que muda (revelações, decisões, feridas, objetos, quem sabe o quê) e onde termina. Sem opinião, sem Markdown. Responda só com o resumo.";

const ARCHIVE_FORMAT = `Responda SOMENTE com JSON válido (sem Markdown):
{"resumo":"3 a 5 frases","novas_fichas":[{"tipo":"character|location|faction|item|creature|species|event|lore|magic_system|religion|region","titulo":"…","resumo":"…","apelidos":["…"]}],
"atualizacoes":[{"ficha":"título EXATO de uma ficha existente","nota":"o que mudou ou o fato novo, em 1–2 frases"}],
"eventos":[{"titulo":"…","quando":"quando acontece na história (como o texto diz)","descricao":"…","participantes":["títulos de fichas"]}],
"estados":[{"personagem":"…","onde":"onde termina o capítulo","fisico":"ferimentos, cansaço, magia gasta","emocional":"…","poder":"…","itens":"armas e objetos","sabe":"o que descobriu neste capítulo"}],
"revelacoes":[{"segredo":"título EXATO de um segredo da lista","quem":"nome do personagem que descobriu, ou leitor"}],
"promessas":[{"titulo":"título EXATO de uma promessa da lista","acao":"plantada|paga"}]}`;

export function archivistMessages(cfg: AgentConfig, index: string, title: string, text: string, story = "") {
  const system = [
    "Você é o ARQUIVISTA de um mundo de ficção. Leia o capítulo aprovado e proponha como atualizar a enciclopédia do mundo.",
    "Regras: só proponha fichas novas para nomes que NÃO estão no índice (confira também os apelidos) e que tenham papel real; " +
    "\"atualizacoes\" são mudanças de estado de fichas existentes (ferido, preso, morto, mudou de lado, descobriu algo, ganhou/perdeu um objeto); " +
    "\"eventos\" são acontecimentos marcantes para a linha do tempo (no máximo 4); \"estados\" é como cada personagem que aparece termina o capítulo; " +
    "\"revelacoes\" e \"promessas\" só com títulos das listas dadas. Não invente nada que o texto não diga.",
    ARCHIVE_FORMAT, authorBlock({ ...cfg, styleGuide: "" }),
  ].filter(Boolean).join("\n\n");
  const user = `## Índice do mundo (título — tipo — apelidos)\n${index}${story ? `\n\n${story}` : ""}\n\n## Capítulo aprovado: "${title}"\n${text}`;
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}

export interface ArchiveProposal {
  resumo: string;
  novas_fichas: { tipo: string; titulo: string; resumo?: string; apelidos?: string[]; existe?: boolean }[];
  atualizacoes: { ficha: string; nota: string; encontrada?: boolean }[];
  eventos: { titulo: string; quando?: string; descricao?: string; participantes?: string[] }[];
  estados: { personagem: string; onde?: string; fisico?: string; emocional?: string; poder?: string; itens?: string; sabe?: string }[];
  revelacoes: { segredo: string; quem: string }[];
  promessas: { titulo: string; acao: "plantada" | "paga" }[];
  capitulo?: number;
}
export function normalizeArchive(p: Partial<ArchiveProposal>): ArchiveProposal {
  const arr = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : []);
  return {
    resumo: String(p.resumo ?? "").slice(0, 2000),
    novas_fichas: arr<ArchiveProposal["novas_fichas"][number]>(p.novas_fichas).filter((f) => f?.titulo).slice(0, 15),
    atualizacoes: arr<ArchiveProposal["atualizacoes"][number]>(p.atualizacoes).filter((a) => a?.ficha && a?.nota).slice(0, 20),
    eventos: arr<ArchiveProposal["eventos"][number]>(p.eventos).filter((e) => e?.titulo).slice(0, 6),
    estados: arr<ArchiveProposal["estados"][number]>(p.estados).filter((e) => e?.personagem).slice(0, 25),
    revelacoes: arr<ArchiveProposal["revelacoes"][number]>(p.revelacoes).filter((e) => e?.segredo && e?.quem).slice(0, 20),
    promessas: arr<ArchiveProposal["promessas"][number]>(p.promessas).filter((e) => e?.titulo && ["plantada", "paga"].includes(e?.acao)).slice(0, 20),
  };
}

// ───────────────────────── execução ─────────────────────────

export interface ReviewItem { agent: string; agentLabel: string; severity: string; quote: string | null; message: string; suggestion: string | null; }
const AGENT_LABEL: Record<string, string> = {
  continuity: "Continuidade", world_rules: "Regras do mundo", dialogue: "Diálogo", prose: "Prosa", structure: "Estrutura", grammar: "Gramática", repetition: "Repetição", critic: "Leitor crítico",
};

async function loadJob(id: string) {
  const [j] = await sql`SELECT id, project_id, user_id, book_id, after_node_id, status, brief, plan, draft, final FROM chapter_jobs WHERE id = ${id}`;
  return j as unknown as Job;
}
async function setStep(id: string, key: string, patch: Record<string, unknown>) {
  await sql`
    UPDATE chapter_jobs SET updated_at = now(), progress = (
      SELECT coalesce(jsonb_agg(CASE WHEN e->>'key' = ${key} THEN e || ${sql.json(patch as never)} ELSE e END ORDER BY ord), '[]'::jsonb)
      FROM jsonb_array_elements(progress) WITH ORDINALITY AS t(e, ord))
    WHERE id = ${id}`;
}
async function addCost(id: string, c: number) { if (c) await sql`UPDATE chapter_jobs SET cost_usd = cost_usd + ${c}, updated_at = now() WHERE id = ${id}`; }
async function fail(id: string, e: unknown, status = "failed") {
  await sql`UPDATE chapter_jobs SET status = ${status}, step = null, error = ${((e as Error)?.message ?? String(e)).slice(0, 600)}, updated_at = now() WHERE id = ${id}`;
}

/** O plano de um capítulo roteirizado na Estrutura: as cenas aprovadas, cada uma com o roteiro completo. */
export async function planFromOutline(outlineChapterId: string, words: number): Promise<Plan | null> {
  const [ch] = await sql`SELECT title, summary, change_end FROM outline_chapters WHERE id = ${outlineChapterId}`;
  if (!ch) return null;
  const scenes = await sql`SELECT title, brief FROM outline_scenes WHERE chapter_id = ${outlineChapterId} ORDER BY number`;
  if (!scenes.length) return null;
  const cenas: PlanScene[] = scenes.map((s) => {
    const b = normalizeBrief(s.brief);
    return { titulo: String(s.title || b.titulo || "Cena"), pov: b.pov || undefined, onde: b.local || undefined, objetivo: b.objetivo || undefined,
      conflito: b.obstaculo || undefined, virada: b.virada || undefined, batidas: (b.batidas ?? []).map(beatLine), personagens: (b.presentes ?? []).map((p) => p.nome), palavras: b.palavras, roteiro: b };
  });
  return normalizePlan({ titulo: String(ch.title), logline: String(ch.summary ?? ""), cenas, fios: [], gancho: cenas[cenas.length - 1]?.roteiro?.gancho ?? String(ch.change_end ?? "") }, words);
}

/** Etapa 1: completa resumos que faltam (Memória da história) e monta o plano (Planejador). */
export async function runPlanning(jobId: string, opts: { instruction?: string; replan?: boolean } = {}) {
  const job = await loadJob(jobId);
  const meta = { projectId: job.project_id, userId: job.user_id ?? undefined };
  try {
    const bible0 = await buildBible(job.project_id, job.book_id, job.after_node_id, `${job.brief.goal}\n${job.brief.notes ?? ""}`, job.brief.povTitle);
    if (!opts.replan && bible0.missingSummaries.length) {
      const scfg = await agentConfig(job.project_id, "summarizer");
      if (scfg.enabled) {
        await setStep(jobId, "summarizer", { status: "running", model: scfg.model });
        await sql`UPDATE chapter_jobs SET step = 'Completando resumos que faltam' WHERE id = ${jobId}`;
        let cost = 0;
        for (const m of bible0.missingSummaries) {
          try {
            const r = await runAgent(scfg, [{ role: "system", content: SUMMARY_SYSTEM }, { role: "user", content: `Capítulo "${m.title}":\n${m.text.slice(0, 60000)}` }], { ...meta, action: "summary", maxTokens: 1500 });
            cost += r.costUsd;
            await sql`UPDATE manuscript_nodes SET summary = ${r.text.trim().slice(0, 2000)} WHERE id = ${m.id} AND (summary IS NULL OR summary = '')`;
          } catch { /* um resumo que falha não para o plano */ }
        }
        await addCost(jobId, cost);
        await setStep(jobId, "summarizer", { status: "done", costUsd: cost, count: bible0.missingSummaries.length });
      }
    } else if (!opts.replan) await setStep(jobId, "summarizer", { status: "skipped" });
    const bible = bible0.missingSummaries.length && !opts.replan
      ? await buildBible(job.project_id, job.book_id, job.after_node_id, `${job.brief.goal}\n${job.brief.notes ?? ""}`, job.brief.povTitle)
      : bible0;

    if (job.brief.outlineChapterId && !opts.replan) {
      const plan = await planFromOutline(job.brief.outlineChapterId, job.brief.words);
      if (plan) {
        await setStep(jobId, "planner", { status: "done", model: "roteiro da Estrutura", costUsd: 0 });
        await sql`UPDATE chapter_jobs SET plan = ${sql.json(plan as never)}, status = 'plan_ready', step = null, error = null, updated_at = now() WHERE id = ${jobId}`;
        return;
      }
    }
    const cfg = await agentConfig(job.project_id, "planner");
    await setStep(jobId, "planner", { status: "running", model: cfg.model, error: null });
    await sql`UPDATE chapter_jobs SET step = 'Planejando as cenas' WHERE id = ${jobId}`;
    const msgs = plannerMessages(cfg, bible, job.brief, opts.replan && job.plan ? { plan: job.plan, instruction: opts.instruction } : undefined);
    const r = await runAgent(cfg, msgs, { ...meta, action: "plan", maxTokens: 8000 });
    await addCost(jobId, r.costUsd);
    const plan = normalizePlan(parseJson<Partial<Plan>>(r.text), job.brief.words);
    if (job.brief.title?.trim()) plan.titulo = job.brief.title.trim();
    await setStep(jobId, "planner", { status: "done", model: r.model, costUsd: r.costUsd });
    await sql`UPDATE chapter_jobs SET plan = ${sql.json(plan as never)}, status = 'plan_ready', step = null, error = null, updated_at = now() WHERE id = ${jobId}`;
  } catch (e) {
    await setStep(jobId, "planner", { status: "failed", error: (e as Error).message?.slice(0, 300) });
    await fail(jobId, e);
  }
}

/** Etapa 2: Escritor cena a cena → revisores em paralelo → Editor-chefe. */
export async function runWriting(jobId: string) {
  const job = await loadJob(jobId);
  const meta = { projectId: job.project_id, userId: job.user_id ?? undefined };
  const plan = job.plan!;
  try {
    const bible = await buildBible(job.project_id, job.book_id, job.after_node_id, `${job.brief.goal}\n${planToText(plan)}`, job.brief.povTitle);
    const chapter = await chapterNumber(job.brief.outlineChapterId, bible);
    bible.edges = await chapterEdges(job.project_id, job.brief.outlineChapterId);
    const guides = await sceneGuides(job.project_id, plan.cenas.map((c, i) => ({ n: i + 1, tipo: c.roteiro?.tipo_cena })));
    // ── Escritor
    const wcfg = await agentConfig(job.project_id, "writer");
    await setStep(jobId, "writer", { status: "running", model: wcfg.model, done: 0, total: plan.cenas.length, error: null });
    const scenes: string[] = [];
    const openItems: string[] = [];
    await sql`UPDATE chapter_jobs SET brief = brief || ${sql.json({ emAberto: [] } as never)} WHERE id = ${jobId}`;
    let wcost = 0;
    for (let i = 0; i < plan.cenas.length; i++) {
      await sql`UPDATE chapter_jobs SET step = ${`Escrevendo a cena ${i + 1} de ${plan.cenas.length}: ${plan.cenas[i].titulo}`} WHERE id = ${jobId}`;
      const before = i === 0 ? bible.tail : scenes.join("\n\n* * *\n\n").slice(-8000);
      const words = plan.cenas[i].palavras ?? 800;
      const r = await runAgent(wcfg, writerMessages(wcfg, await sceneBible(job.project_id, bible, plan, i, chapter, job.brief.povTitle), job.brief, plan, i, before), { ...meta, action: "write", maxTokens: Math.min(16000, Math.round(words * 3) + 2500) });
      wcost += r.costUsd;
      await addCost(jobId, r.costUsd);
      const so = splitOpen(r.text);
      scenes.push(cleanProse(so.text));
      for (const o of so.open) if (!openItems.some((x) => x.toLowerCase() === o.toLowerCase())) openItems.push(`${plan.cenas[i].titulo}: ${o}`);
      if (so.open.length) await sql`UPDATE chapter_jobs SET brief = brief || ${sql.json({ emAberto: openItems } as never)} WHERE id = ${jobId}`;
      const draft = scenes.join("\n\n* * *\n\n");
      await sql`UPDATE chapter_jobs SET draft = ${draft}, updated_at = now() WHERE id = ${jobId}`;
      await setStep(jobId, "writer", { done: i + 1, model: r.model, costUsd: wcost });
    }
    const draft = scenes.join("\n\n* * *\n\n");
    await setStep(jobId, "writer", { status: "done" });

    // ── revisores (mesmos da Sala de Revisão) sobre o rascunho
    const reviewers = job.brief.reviewers.filter((k) => (REVIEW_AGENTS as readonly string[]).includes(k));
    await sql`UPDATE chapter_jobs SET step = ${`Revisando com ${reviewers.length} revisores`} WHERE id = ${jobId}`;
    const plain = proseToPlain(draft);
    const pick = await reviewEntryIds(job.project_id, plain, await citedEntries(job.project_id, plain));
    const ctx: ReviewContext = {
      nodeId: "", title: plan.titulo || "Novo capítulo", kind: "capítulo", text: plain, words: countWords(plain),
      where: `${bible.where}\nCapítulo novo (rascunho): "${plan.titulo}"${job.brief.povTitle ? `\nPonto de vista: ${job.brief.povTitle}` : ""}`,
      previous: bible.previous, next: "",
      cited: await entityBrief(job.project_id, pick.cited.ids, ENTRY_MAX, pick.cited.full),
      characters: await entityBrief(job.project_id, pick.chars, CHARS_MAX, pick.cited.full),
      rules: await entityBrief(job.project_id, pick.rules.ids, RULES_MAX, pick.rules.full),
      script: await chapterScript(job.brief.outlineChapterId),
      guides, edges: bible.edges, prevEnd: bible.tail.slice(-1200),
      story: await continuityFor(job.project_id, chapter, job.brief.outlineChapterId ?? null),
    };
    const norm = normMap(plain);
    const items: ReviewItem[] = [];
    await Promise.allSettled(reviewers.map(async (key) => {
      const cfg = await agentConfig(job.project_id, key);
      if (!cfg.enabled) { await setStep(jobId, `r:${key}`, { status: "skipped" }); return; }
      await setStep(jobId, `r:${key}`, { status: "running", model: cfg.model });
      try {
        const p = buildPrompt(key, ctx, authorBlock(cfg));
        const r = await runAgent(cfg, [{ role: "system", content: p.system }, { role: "user", content: p.user }], { ...meta, action: "draft_review", maxTokens: 12000 });
        await addCost(jobId, r.costUsd);
        const list = parseComments(r.text).slice(0, p.max);
        for (const c of list) {
          const a = c.trecho ? anchorQuote(plain, norm, String(c.trecho)) : null;
          items.push({ agent: key, agentLabel: AGENT_LABEL[key] ?? key, severity: SEVERITY(c.gravidade), quote: a?.quote ?? (c.trecho ? String(c.trecho) : null), message: String(c.problema).trim(), suggestion: (c.sugestao ?? "").toString().trim() || null });
        }
        await setStep(jobId, `r:${key}`, { status: "done", model: r.model, costUsd: r.costUsd, count: list.length });
      } catch (e) {
        await setStep(jobId, `r:${key}`, { status: "failed", error: (e as Error).message?.slice(0, 300) });
      }
    }));
    // abertura com fala: conferida sem IA
    const firstLine = plain.split("\n").find((l) => l.trim()) ?? "";
    if (opensWithSpeech(plain)) items.push({ agent: "structure", agentLabel: "Abertura", severity: "alta", quote: firstLine.trim().slice(0, 300),
      message: "O capítulo abre com fala. Abra com narração que diga com quem estamos, onde e quanto tempo passou, e só depois traga a fala.", suggestion: null });
    // vocabulário do mundo: palavras banidas e anacronismos no rascunho (sem IA) viram anotações para o Editor-chefe
    const banned = await activeBanned(job.project_id);
    const seenTerm = new Set<string>();
    for (const h of scanBanned(plain, banned)) {
      const k = `${h.term}|${h.match.toLowerCase()}`;
      if (seenTerm.has(k)) continue;
      seenTerm.add(k);
      const b = banned.find((x) => x.id === h.termId);
      const anac = b?.category === "anacronismo";
      const s0 = Math.max(plain.lastIndexOf(".", h.index) + 1, plain.lastIndexOf("\n", h.index) + 1, h.index - 160);
      const e1 = plain.indexOf(".", h.index + h.match.length);
      const quote = plain.slice(s0, e1 < 0 ? Math.min(plain.length, h.index + 160) : e1 + 1).trim();
      items.push({ agent: "vocabulary", agentLabel: "Vocabulário do mundo", severity: h.severity === "bloquear" || anac ? "alta" : "media", quote,
        message: anac ? `"${h.match}" não existe neste mundo.` : `"${h.match}" está na lista de expressões banidas do livro.`, suggestion: h.hint || null });
    }
    const sevOrder: Record<string, number> = { alta: 0, media: 1, baixa: 2 };
    items.sort((a, b) => (sevOrder[a.severity] ?? 3) - (sevOrder[b.severity] ?? 3));
    await sql`UPDATE chapter_jobs SET review = ${sql.json(items as never)}, updated_at = now() WHERE id = ${jobId}`;

    // ── Editor-chefe
    const ecfg = await agentConfig(job.project_id, "chief_editor");
    let final = draft, notes = "";
    if (ecfg.enabled) {
      await setStep(jobId, "chief_editor", { status: "running", model: ecfg.model });
      await sql`UPDATE chapter_jobs SET step = 'Editor-chefe preparando a versão final' WHERE id = ${jobId}`;
      const words = countWords(plain);
      const r = await runAgent(ecfg, editorMessages(ecfg, { ...bible, guides, secrets: await secretsForScene(job.project_id, chapter, await castOf(job.project_id, planToText(plan))) }, job.brief, plan, draft, items), { ...meta, action: "edit", maxTokens: Math.min(32000, Math.round(words * 2.6) + 3000) });
      await addCost(jobId, r.costUsd);
      const out = splitEditor(r.text);
      if (countWords(out.text) >= words * 0.5) { final = out.text; notes = out.notes; }
      else notes = "- O Editor-chefe devolveu um texto curto demais; mantive o rascunho do Escritor como versão final.";
      await setStep(jobId, "chief_editor", { status: "done", model: r.model, costUsd: r.costUsd });
    } else await setStep(jobId, "chief_editor", { status: "skipped" });

    const left = [...new Set(scanBanned(proseToPlain(final), banned).filter((h) => h.severity === "bloquear" || banned.find((x) => x.id === h.termId)?.category === "anacronismo").map((h) => h.match.toLowerCase()))];
    if (opensWithSpeech(proseToPlain(final))) notes = `${notes ? `${notes}\n` : ""}- ATENÇÃO: a versão final ainda abre com fala. Situe o leitor antes, ou use "Reescrever com estas anotações".`;
    if (left.length) notes = `${notes ? `${notes}\n` : ""}- ATENÇÃO: a versão final ainda tem palavras que não existem neste mundo ou estão bloqueadas: ${left.map((w) => `"${w}"`).join(", ")}. Troque antes de aprovar, ou use "Reescrever com estas anotações".`;
    await sql`UPDATE chapter_jobs SET final = ${final}, editor_notes = ${notes}, status = 'ready', step = null, error = null, updated_at = now() WHERE id = ${jobId}`;
  } catch (e) {
    await sql`UPDATE chapter_jobs SET progress = (SELECT coalesce(jsonb_agg(CASE WHEN e->>'status' = 'running' THEN e || '{"status":"failed"}'::jsonb ELSE e END ORDER BY ord), '[]'::jsonb) FROM jsonb_array_elements(progress) WITH ORDINALITY AS t(e, ord)) WHERE id = ${jobId}`;
    await fail(jobId, e);
  }
}

/** Antes de "Reescrever com estas anotações": separa as anotações que dependem de uma decisão do autor sobre o mundo
 *  (regra, custo, motivo, costume ou tecnologia que não estão definidos) das que o Escritor resolve sozinho. */
export function rewriteCheckMessages(cfg: AgentConfig, rules: string, entities: string, items: ReviewItem[], open: string[]) {
  const system = [
    "Você é o GUARDIÃO DO MUNDO de um romance em português do Brasil. Os revisores fizeram anotações num capítulo que vai ser reescrito.",
    "Sua tarefa: achar as anotações que o Escritor NÃO consegue resolver sem inventar um fato do mundo que não está definido nas fichas abaixo — uma regra, um custo ou limite de magia, um motivo de personagem, um costume, uma lei, uma tecnologia, um objeto, uma palavra do mundo. " +
      "Para cada uma (ou grupo de anotações sobre o mesmo ponto), escreva UMA pergunta curta e concreta ao autor, diga por que ela importa para a cena e sugira 2 ou 3 respostas possíveis coerentes com o que já existe.",
    "NÃO pergunte o que o Escritor resolve sozinho com técnica (ritmo, clareza, repetição, diálogo, mostrar em vez de contar, posição de personagens na cena). NÃO pergunte o que já está respondido nas fichas. Os itens \"deixados em aberto pelo Escritor\" são, por definição, decisões do autor: transforme cada um em pergunta.",
    "Em \"onde\", diga em que ficha a resposta deveria ficar (nome exato da ficha, se existir) ou \"bíblia\".",
    `${JSON_ONLY_TXT} Formato: {"decisoes":[{"anotacoes":[1,4],"pergunta":"…","por_que":"…","opcoes":["…","…"],"onde":"…"}]}. Se nenhuma anotação depende do autor: {"decisoes":[]}.`,
    authorBlock(cfg),
  ].filter(Boolean).join("\n\n");
  const list = items.map((it, i) => `${i + 1}. ${itemLine(it).slice(2)}`).join("\n");
  const user = [
    rules && `## Regras do mundo (fichas)\n${rules}`,
    entities && `## Fichas citadas no capítulo\n${entities}`,
    `## Anotações dos revisores\n${list || "(nenhuma)"}`,
    open.length ? `## Deixado em aberto pelo Escritor\n${open.map((o, i) => `E${i + 1}. ${o}`).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
  return [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
}
const JSON_ONLY_TXT = "Responda SOMENTE com um objeto JSON válido, sem texto antes ou depois.";

export async function runRewriteCheck(jobId: string) {
  const job = await loadJob(jobId);
  const [row] = await sql`SELECT review, draft FROM chapter_jobs WHERE id = ${jobId}`;
  const items = (Array.isArray(row?.review) ? row.review : []) as ReviewItem[];
  const open = (job.brief.emAberto ?? []) as string[];
  try {
    const bible = await buildBible(job.project_id, job.book_id, job.after_node_id, `${job.brief.goal}\n${proseToPlain(String(row?.draft ?? "")).slice(0, 20000)}`, job.brief.povTitle);
    const cfg = await agentConfig(job.project_id, "guardian");
    const r = await runJsonAgent(cfg, rewriteCheckMessages(cfg, bible.rules, bible.entities, items, open),
      { projectId: job.project_id, userId: job.user_id ?? undefined, action: "rewrite_check", maxTokens: 5000 });
    await addCost(jobId, r.costUsd);
    const out = parseJson<{ decisoes?: any[] }>(r.text);
    const decisoes: Decisao[] = (out.decisoes ?? []).filter((d) => d?.pergunta).slice(0, 12).map((d) => ({
      anotacoes: (Array.isArray(d.anotacoes) ? d.anotacoes : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0 && n <= items.length),
      pergunta: String(d.pergunta).trim().slice(0, 600), por_que: String(d.por_que ?? "").trim().slice(0, 600),
      opcoes: (Array.isArray(d.opcoes) ? d.opcoes : []).map((o: unknown) => String(o).trim()).filter(Boolean).slice(0, 4), onde: String(d.onde ?? "bíblia").trim().slice(0, 160),
    }));
    await sql`UPDATE chapter_jobs SET brief = brief || ${sql.json({ rewriteCheck: { status: "done", decisoes, at: new Date().toISOString() } } as never)}, updated_at = now() WHERE id = ${jobId}`;
  } catch (e) {
    await sql`UPDATE chapter_jobs SET brief = brief || ${sql.json({ rewriteCheck: { status: "failed", error: ((e as Error).message ?? "erro").slice(0, 400) } } as never)}, updated_at = now() WHERE id = ${jobId}`;
  }
}

/** Depois de aprovar: o Arquivista propõe resumo, fichas novas, mudanças de estado e eventos. */
export async function runArchivist(jobId: string) {
  const [j] = await sql`SELECT j.project_id, j.user_id, j.brief, j.book_id, n.id AS node_id, n.title, n.body_text FROM chapter_jobs j JOIN manuscript_nodes n ON n.id = j.node_id WHERE j.id = ${jobId}`;
  try {
    if (!j) throw new Error("capítulo não encontrado");
    const cfg = await agentConfig(j.project_id, "archivist");
    const rows = await sql`SELECT title, type::text AS type, aliases FROM entries WHERE project_id = ${j.project_id} AND status <> 'archived' AND type NOT IN ('chapter','scene') ORDER BY importance DESC, title`;
    let index = "";
    for (const r of rows) { const l = `${r.title} — ${r.type}${(r.aliases as string[])?.length ? ` — ${(r.aliases as string[]).join(", ")}` : ""}\n`; if (index.length + l.length > 14000) break; index += l; }
    const sec = await secretsText(j.project_id), prom = await promisesText(j.project_id);
    const story = [sec && `## Segredos da trama (use o título exato)\n${sec}`, prom && `## Promessas e pagamentos (use o título exato)\n${prom}`].filter(Boolean).join("\n\n");
    const r = await runAgent(cfg, archivistMessages(cfg, index, String(j.title), String(j.body_text ?? "").slice(0, 80000), story), { projectId: j.project_id, userId: j.user_id ?? undefined, action: "archive", maxTokens: 9000 });
    const proposal = normalizeArchive(parseJson<Partial<ArchiveProposal>>(r.text));
    // número do capítulo: o da Estrutura, se veio de lá; senão a posição entre os capítulos do livro
    const oc = j.brief?.outlineChapterId ? (await sql`SELECT number FROM outline_chapters WHERE id = ${j.brief.outlineChapterId}`)[0] : null;
    if (oc) proposal.capitulo = Number(oc.number);
    else {
      const order = await bookOrder(String(j.book_id));
      const chapters = order.filter((x) => x.kind === "chapter");
      proposal.capitulo = Math.max(1, chapters.findIndex((x) => x.id === j.node_id) + 1);
    }
    // marca o que já existe / não existe, para a tela já deixar desmarcado
    const known = new Set(rows.flatMap((x) => [String(x.title), ...((x.aliases as string[]) ?? [])]).map((s) => s.trim().toLocaleLowerCase("pt-BR")));
    const has = (s: string) => known.has(String(s).trim().toLocaleLowerCase("pt-BR"));
    proposal.novas_fichas = proposal.novas_fichas.map((f) => ({ ...f, existe: has(f.titulo) }));
    proposal.atualizacoes = proposal.atualizacoes.map((a) => ({ ...a, encontrada: has(a.ficha) }));
    await sql`UPDATE chapter_jobs SET archive = ${sql.json({ status: "ready", proposal, model: r.model, costUsd: r.costUsd } as never)}, cost_usd = cost_usd + ${r.costUsd}, updated_at = now() WHERE id = ${jobId}`;
  } catch (e) {
    await sql`UPDATE chapter_jobs SET archive = ${sql.json({ status: "failed", error: (e as Error).message?.slice(0, 400) } as never)}, updated_at = now() WHERE id = ${jobId}`;
  }
}

// ───────────────────────── estimativa ─────────────────────────

const price = (model: string) => MODELS[model]?.price ?? null;
const usd = (model: string, tin: number, tout: number) => { const p = price(model); return p ? (tin * p[0] + tout * p[1]) / 1_000_000 : null; };

export async function estimateJob(projectId: string, bookId: string, afterNodeId: string | null, words: number, reviewers: string[], goal = "", pov?: string | null) {
  const bible = await buildBible(projectId, bookId, afterNodeId, goal, pov);
  const bibleChars = bible.previous.length + bible.tail.length + bible.entities.length + bible.rules.length;
  const outTok = Math.round(words * 1.7);
  const scenes = Math.max(2, Math.min(6, Math.round(words / 900)));
  const cfg = async (k: string) => agentConfig(projectId, k);
  const planner = await cfg("planner"), writer = await cfg("writer"), editor = await cfg("chief_editor"), summ = await cfg("summarizer");
  const parts: { key: string; label: string; model: string; usd: number | null }[] = [];
  if (bible.missingSummaries.length && summ.enabled) {
    const chars = bible.missingSummaries.reduce((s, m) => s + Math.min(60000, m.text.length), 0);
    parts.push({ key: "summarizer", label: `Memória (${bible.missingSummaries.length} resumos)`, model: summ.model, usd: usd(summ.model, chars / 3.6, 300 * bible.missingSummaries.length) });
  }
  parts.push({ key: "planner", label: "Planejador", model: planner.model, usd: usd(planner.model, (bibleChars + 3000) / 3.6, 2500) });
  const writerIn = scenes * (bible.entities.length + bible.rules.length + 4000 + 3000 + 8000) / 3.6;
  parts.push({ key: "writer", label: `Escritor (~${scenes} cenas)`, model: writer.model, usd: usd(writer.model, writerIn, outTok) });
  let revTotal = 0; let revKnown = true;
  for (const k of reviewers) {
    const c = await cfg(k);
    if (!c.enabled) continue;
    const v = usd(c.model, (words * 6 + 16000) / 3.6, k === "grammar" ? 3000 : 2000);
    if (v == null) revKnown = false; else revTotal += v;
  }
  if (reviewers.length) parts.push({ key: "reviewers", label: `${reviewers.length} revisores`, model: "", usd: revKnown ? revTotal : null });
  if (editor.enabled) parts.push({ key: "chief_editor", label: "Editor-chefe", model: editor.model, usd: usd(editor.model, (words * 6 + 12000 + 6000) / 3.6, outTok + 800) });
  const planUsd = parts.filter((p) => p.key === "summarizer" || p.key === "planner").reduce((s, p) => s + (p.usd ?? 0), 0);
  const writeUsd = parts.filter((p) => !["summarizer", "planner"].includes(p.key)).reduce((s, p) => s + (p.usd ?? 0), 0);
  const labeled = parts.map((p) => ({ ...p, modelLabel: p.model ? MODELS[p.model]?.label ?? p.model : "" }));
  return { parts: labeled, planUsd, writeUsd, totalUsd: planUsd + writeUsd, missingSummaries: bible.missingSummaries.length, chapterIndex: bible.chapterIndex };
}
