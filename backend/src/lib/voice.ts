// Voz e vícios de IA: perfis de voz dos personagens, trechos-modelo (few-shot) e palavras banidas.
// Os blocos entram nos pedidos de quem escreve ou revisa a prosa.
import { sql } from "../db/raw";

export interface Voice { entry_id: string; desejo: string; necessidade: string; medo: string; falha: string; registro: string; frases: string; vocabulario: string; evita: string; cacoetes: string; amostras: string[]; }
export interface Banned { id: string; term: string; is_regex: boolean; category: string; hint: string; severity: "avisar" | "bloquear"; }
export interface Sample { id: string; title: string; scene_type: string; pov_entry_id: string | null; excerpt: string; why: string; }

/** Agentes que recebem palavras banidas e trechos-modelo. */
export const STYLE_AGENTS = new Set(["writer", "chief_editor", "selection", "prose", "dialogue", "analyst"]);

export function voiceLines(v: Voice): string[] {
  const out: string[] = [];
  const add = (k: string, x: string) => { if (x?.trim()) out.push(`${k}: ${x.trim()}`); };
  add("Quer (consciente)", v.desejo); add("Precisa (sem saber)", v.necessidade); add("Medo", v.medo); add("Falha fatal", v.falha);
  const voz: string[] = [];
  if (v.registro?.trim()) voz.push(`registro ${v.registro.trim()}`);
  if (v.frases?.trim()) voz.push(`frases ${v.frases.trim()}`);
  if (v.vocabulario?.trim()) voz.push(`usa ${v.vocabulario.trim()}`);
  if (v.evita?.trim()) voz.push(`nunca diz ${v.evita.trim()}`);
  if (v.cacoetes?.trim()) voz.push(`cacoetes ${v.cacoetes.trim()}`);
  if (voz.length) out.push(`VOZ: ${voz.join("; ")}`);
  const am = (v.amostras ?? []).filter((s) => s?.trim()).slice(0, 4);
  if (am.length) out.push(`Falas de exemplo: ${am.map((s) => `"${s.trim()}"`).join(" | ")}`);
  return out;
}

export async function voicesFor(ids: string[]): Promise<Map<string, Voice>> {
  if (!ids.length) return new Map();
  const rows = (await sql`SELECT * FROM character_voices WHERE entry_id = ANY(${ids}::uuid[])`) as unknown as Voice[];
  return new Map(rows.map((r) => [r.entry_id, r]));
}

export async function activeBanned(projectId: string): Promise<Banned[]> {
  return (await sql`SELECT id, term, is_regex, category, hint, severity FROM style_banned_terms WHERE project_id = ${projectId} AND active ORDER BY severity DESC, created_at`) as unknown as Banned[];
}

export async function activeSamples(projectId: string): Promise<Sample[]> {
  return (await sql`SELECT id, title, scene_type, pov_entry_id, excerpt, why FROM style_samples WHERE project_id = ${projectId} AND active ORDER BY created_at DESC LIMIT 12`) as unknown as Sample[];
}

const SCENE_PT: Record<string, string> = { geral: "geral", dialogo: "diálogo", acao: "ação", introspeccao: "introspecção", ambiente: "ambiente", tensao: "tensão" };

/** Bloco de estilo para o pedido: o que nunca escrever e os trechos que mostram a voz do livro. */
export function styleBlock(banned: Banned[], samples: Sample[], maxSampleChars = 3500): string {
  const parts: string[] = [];
  const line = (b: Banned) => `- ${b.is_regex ? `padrão /${b.term}/` : `"${b.term}"`}${b.hint ? ` → ${b.hint}` : ""}`;
  const world = banned.filter((b) => b.category === "anacronismo");
  const style = banned.filter((b) => b.category !== "anacronismo");
  if (world.length) parts.push(`## Palavras e coisas que NÃO existem neste mundo (nunca use, nem no plural nem em variações; use a troca indicada)\n${world.map(line).join("\n")}`);
  if (style.length) parts.push(`## Expressões banidas neste livro (não use nenhuma, nem variações)\n${style.map(line).join("\n")}`);
  if (samples.length) {
    const picked: string[] = []; let used = 0;
    for (const s of samples) {
      const t = `### ${s.title || "Trecho"} (${SCENE_PT[s.scene_type] ?? s.scene_type})\n${s.why ? `O que imitar: ${s.why}\n` : ""}"""\n${s.excerpt.trim()}\n"""`;
      if (used + t.length > maxSampleChars && picked.length) break;
      picked.push(t); used += t.length;
    }
    parts.push(`## Trechos-modelo aprovados pelo autor (imite o jeito, nunca copie as frases nem os fatos)\n${picked.join("\n\n")}`);
  }
  return parts.join("\n\n");
}

/** Expressão simples vira busca por palavra inteira, aceitando o plural ("carro" pega "carros", não "carroça"). */
export function plainPattern(term: string) {
  const esc = term.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return `(?<![\\p{L}\\p{N}])${esc}(?:s|es)?(?![\\p{L}\\p{N}])`;
}

/** Procura as expressões banidas no texto (sem IA). */
export function scanBanned(text: string, banned: Banned[]) {
  const hits: { termId: string; term: string; severity: string; hint: string; index: number; match: string }[] = [];
  for (const b of banned) {
    let re: RegExp;
    try { re = new RegExp(b.is_regex ? b.term : plainPattern(b.term), "giu"); } catch { continue; }
    for (const m of text.matchAll(re)) { if (m[0]) hits.push({ termId: b.id, term: b.term, severity: b.severity, hint: b.hint, index: m.index ?? 0, match: m[0] }); if (hits.length > 400) break; }
  }
  return hits.sort((a, b) => a.index - b.index);
}

/** Lista inicial de vícios comuns de IA em português (o autor ajusta à vontade). */
export const STARTER_BANNED: { term: string; is_regex?: boolean; category: string; hint: string; severity?: "avisar" | "bloquear" }[] = [
  { term: "respirou fundo", category: "vicio_ia", hint: "mostre a tensão por uma ação concreta" },
  { term: "soltou um suspiro", category: "vicio_ia", hint: "corte ou troque por gesto específico" },
  { term: "um arrepio percorreu", category: "vicio_ia", hint: "sensação física específica e única da cena" },
  { term: "o coração disparou", category: "vicio_ia", hint: "reação do corpo que só esse personagem teria" },
  { term: "a tensão era palpável", category: "cliche", hint: "mostre a tensão; não diga que ela existe" },
  { term: "o silêncio era ensurdecedor", category: "cliche", hint: "descreva o que se ouve no silêncio" },
  { term: "um misto de", category: "vicio_ia", hint: "escolha a emoção dominante e mostre-a" },
  { term: "algo dentro dele", category: "vicio_ia", hint: "nomeie o que é" },
  { term: "algo dentro dela", category: "vicio_ia", hint: "nomeie o que é" },
  { term: "sem perceber", category: "vicio_ia", hint: "corte; o leitor percebe sozinho" },
  { term: "sorriu de canto", category: "cliche", hint: "gesto próprio do personagem" },
  { term: "seus olhos brilharam", category: "cliche", hint: "corte ou troque por ação" },
  { term: "deixou escapar", category: "muleta_dialogo", hint: "use disse, ou só a fala" },
  { term: "como se o mundo", category: "vicio_ia", hint: "comparação concreta e do mundo do livro" },
  { term: "n[ãa]o era (?:apenas |só )?[^.,;]{1,40}[.,;] ?[EeÉé]ra ", is_regex: true, category: "vicio_ia", hint: "estrutura \"não era X. Era Y.\": diga direto o que é" },
];
