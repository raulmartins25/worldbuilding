// Linguista: gerador de nomes que segue as regras do mundo, e a checagem de nomes fáceis de confundir.
import type { AgentConfig } from "./agentRunner";
import { JSON_ONLY } from "./jsonAgent";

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
