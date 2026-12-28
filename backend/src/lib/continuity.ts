// Continuidade cena a cena, sem IA: segue cada personagem e cada objeto pelo roteiro (entrada → saída de cada cena)
// e aponta furos prováveis: ferimento que some, objeto que muda de mão sem cena, quem esquece o que já descobriu,
// troca de lugar sem tempo de passagem.
import { sql } from "../db/raw";
import { normalizeBrief, type Present, type Saida } from "./outline";

export interface Step {
  sceneId: string; cap: number; cena: number; titulo: string; local: string; tempo: string; written: boolean;
  chars: { nome: string; entra?: Present; sai?: Saida }[];
  objetos: { objeto: string; com?: string; onde?: string }[];
}
export interface Issue { gravidade: "alta" | "media" | "baixa"; tipo: string; texto: string; cap: number; cena: number; sceneId: string; nome?: string; }

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const WOUND = /(ferid|ferimento|machuc|dolorid|\bdor\b|doendo|enfaixad|sangr|quebrad|fratur|cortad|corte\b|queimad|mancando|manca\b|envenen|tala\b|curativo|faixa|hematoma|ombro.*(ruim|preso)|costela)/;
const HEAL = /(curad|cicatriz|sarou|sarad|recuper|sem dor|ja nao doi|tratad|curou)/;
const STOP = new Set(["a", "o", "as", "os", "de", "da", "do", "das", "dos", "e", "que", "em", "no", "na", "nos", "nas", "um", "uma", "para", "por", "com", "se", "ao", "foi", "ele", "ela", "seu", "sua", "nao", "esta", "esta", "mais", "como"]);
const words = (s: string) => fold(s).replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
const key = (n: string) => fold(n).trim();

/** Alguma sequência de 3 palavras significativas de `a` aparece em `b`? (o que ele sabia volta como "não sabe") */
function overlaps(a: string, b: string) {
  const wa = words(a), wb = words(b).join(" ");
  if (wa.length < 2) return false;
  for (let i = 0; i + 2 <= wa.length; i++) {
    const tri = wa.slice(i, i + Math.min(3, wa.length - i)).join(" ");
    if (tri.split(" ").length >= 2 && wb.includes(tri)) return true;
  }
  return false;
}

export async function continuity(pid: string): Promise<{ steps: Step[]; issues: Issue[]; filled: number; total: number }> {
  const rows = await sql`SELECT s.id, s.number AS cena, s.title, s.brief, c.number AS cap, c.node_id FROM outline_scenes s JOIN outline_chapters c ON c.id = s.chapter_id
    WHERE s.project_id = ${pid} ORDER BY c.number, s.number`;
  const steps: Step[] = rows.map((r) => {
    const b = normalizeBrief(r.brief);
    const names = new Map<string, string>();
    for (const p of b.presentes ?? []) names.set(key(p.nome), p.nome);
    for (const x of b.estados_saida ?? []) if (!names.has(key(x.nome))) names.set(key(x.nome), x.nome);
    return {
      sceneId: String(r.id), cap: Number(r.cap), cena: Number(r.cena), titulo: String(r.title || b.titulo || "Cena"), local: b.local ?? "", tempo: b.tempo_desde_anterior ?? "", written: !!r.node_id,
      chars: [...names.entries()].map(([k, nome]) => ({ nome, entra: (b.presentes ?? []).find((p) => key(p.nome) === k), sai: (b.estados_saida ?? []).find((x) => key(x.nome) === k) })),
      objetos: b.objetos ?? [],
    };
  });

  const issues: Issue[] = [];
  const last = new Map<string, { step: Step; sai?: Saida; entra?: Present }>();      // último estado conhecido de cada personagem
  const knows = new Map<string, { txt: string; step: Step }[]>();                     // o que cada um já descobriu
  const holder = new Map<string, { com: string; step: Step }>();                      // com quem está cada objeto
  let filled = 0, total = 0;
  const where = (s: Step) => `cap. ${s.cap}, cena ${s.cena}`;

  for (const st of steps) {
    for (const ch of st.chars) {
      const k = key(ch.nome);
      if (ch.entra) total++;
      if (ch.entra && ch.sai) filled++;
      const prev = last.get(k);
      if (prev && ch.entra) {
        const before = fold(prev.sai?.fisico || prev.entra?.fisico || "");
        const now = fold(ch.entra.fisico ?? "");
        if (WOUND.test(before) && !WOUND.test(now) && !HEAL.test(now) && !HEAL.test(before)) {
          issues.push({ gravidade: "media", tipo: "ferimento", nome: ch.nome, cap: st.cap, cena: st.cena, sceneId: st.sceneId,
            texto: `${ch.nome} saiu da ${where(prev.step)} com "${prev.sai?.fisico || prev.entra?.fisico}" e entra aqui ${now ? `com "${ch.entra.fisico}"` : "sem ferimento anotado"}. Sarou? Diga como, ou mantenha o ferimento.` });
        }
        const exitWhere = prev.sai?.onde?.trim();
        if (exitWhere && st.local && !st.tempo.trim() && !fold(st.local).includes(fold(exitWhere).split(/[,—-]/)[0].trim()) && !fold(exitWhere).includes(fold(st.local).split(/[,—-]/)[0].trim())) {
          issues.push({ gravidade: "baixa", tipo: "lugar", nome: ch.nome, cap: st.cap, cena: st.cena, sceneId: st.sceneId,
            texto: `${ch.nome} saiu da ${where(prev.step)} em "${exitWhere}" e esta cena é em "${st.local}", sem "tempo desde a cena anterior". O caminho ou o tempo de viagem está claro?` });
        }
      }
      if (ch.entra?.nao_sabe) {
        const k2 = knows.get(k)?.find((x) => overlaps(x.txt, ch.entra!.nao_sabe!));
        if (k2) issues.push({ gravidade: "alta", tipo: "saber", nome: ch.nome, cap: st.cap, cena: st.cena, sceneId: st.sceneId,
          texto: `${ch.nome} descobriu na ${where(k2.step)} que "${k2.txt}", mas aqui está marcado que NÃO sabe "${ch.entra.nao_sabe}".` });
      }
      // objetos que o personagem carrega ao entrar: estavam com outra pessoa?
      if (ch.entra?.itens) {
        const it = fold(ch.entra.itens);
        for (const [obj, h] of holder) {
          if (obj.length >= 3 && new RegExp(`\\b${obj.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(it) && h.com && key(h.com) !== k) {
            issues.push({ gravidade: "media", tipo: "objeto", nome: ch.nome, cap: st.cap, cena: st.cena, sceneId: st.sceneId,
              texto: `"${obj}" estava com ${h.com} no fim da ${where(h.step)} e aparece com ${ch.nome} aqui. Em que cena ele passou de mão?` });
          }
        }
      }
      if (ch.sai?.sabe?.trim()) { const l = knows.get(k) ?? []; l.push({ txt: ch.sai.sabe.trim(), step: st }); knows.set(k, l); }
      if (ch.entra || ch.sai) last.set(k, { step: st, sai: ch.sai, entra: ch.entra });
    }
    for (const o of st.objetos) if (o.com?.trim()) holder.set(fold(o.objeto).trim(), { com: o.com.trim(), step: st });
  }
  return { steps, issues: issues.slice(0, 80), filled, total };
}
