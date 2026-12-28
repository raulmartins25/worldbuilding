// Aba "Voz" da ficha de personagem: psicologia (quer, precisa, medo, falha) e como ele fala.
// O Escritor, o Editor-chefe e o revisor de Diálogo recebem isso sempre que o personagem aparece.
import { useEffect, useState } from "react";
import { IconPlus, IconX, IconCheck, IconLoader2 } from "@tabler/icons-react";
import { api } from "../../lib/api";

interface Voice { desejo: string; necessidade: string; medo: string; falha: string; registro: string; frases: string; vocabulario: string; evita: string; cacoetes: string; amostras: string[]; }
const EMPTY: Voice = { desejo: "", necessidade: "", medo: "", falha: "", registro: "", frases: "", vocabulario: "", evita: "", cacoetes: "", amostras: [] };

const FIELDS: { k: keyof Omit<Voice, "amostras">; label: string; ph: string; group: "psi" | "voz"; rows?: number }[] = [
  { k: "desejo", label: "Quer (o que acha que quer)", ph: "Vingar o orfanato.", group: "psi" },
  { k: "necessidade", label: "Precisa (sem saber)", ph: "Aceitar depender de alguém de novo.", group: "psi" },
  { k: "medo", label: "Medo", ph: "Ficar sozinho outra vez.", group: "psi" },
  { k: "falha", label: "Falha fatal", ph: "Age sozinho e esconde o que sente.", group: "psi" },
  { k: "registro", label: "Registro", ph: "militar, seco; formal com superiores", group: "voz" },
  { k: "frases", label: "Frases", ph: "curtas, sem adjetivos; quase nunca pergunta", group: "voz" },
  { k: "vocabulario", label: "Vocabulário típico", ph: "termos de tropa, \"positivo\", nomes pelo sobrenome", group: "voz", rows: 2 },
  { k: "evita", label: "Nunca diz / evita", ph: "\"por favor\", falar do orfanato, palavrões na frente de Selena", group: "voz", rows: 2 },
  { k: "cacoetes", label: "Cacoetes", ph: "responde com outra pergunta quando acuado; repete a última palavra do outro", group: "voz", rows: 2 },
];

export function VoiceTab({ entryId }: { entryId: string }) {
  const [v, setV] = useState<Voice>(EMPTY);
  const [state, setState] = useState<"loading" | "idle" | "dirty" | "saving" | "saved" | "error">("loading");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setState("loading");
    api.get<{ voice: Voice | null }>(`/entries/${entryId}/voice`)
      .then((r) => { if (live) { setV({ ...EMPTY, ...(r.voice ?? {}), amostras: r.voice?.amostras ?? [] }); setState("idle"); } })
      .catch((e) => { if (live) { setErr(String(e?.message ?? e)); setState("error"); } });
    return () => { live = false; };
  }, [entryId]);

  const set = <K extends keyof Voice>(k: K, val: Voice[K]) => { setV((x) => ({ ...x, [k]: val })); setState("dirty"); };
  async function save() {
    setState("saving"); setErr(null);
    try { await api.put(`/entries/${entryId}/voice`, v); setState("saved"); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); setState("error"); }
  }

  if (state === "loading") return <p className="muted" style={{ fontSize: 13 }}>Carregando…</p>;
  const field = (f: (typeof FIELDS)[number]) => (
    <label key={f.k} className="vt-field">
      <span>{f.label}</span>
      <textarea rows={f.rows ?? 1} value={v[f.k]} placeholder={f.ph} onChange={(e) => set(f.k, e.target.value)} onBlur={() => { if (state === "dirty") void save(); }} />
    </label>
  );
  return (
    <div className="vt">
      <p className="muted vt-intro">O Escritor e o revisor de Diálogo recebem isto sempre que o personagem aparece numa cena. Quanto mais concreto, menos as vozes ficam iguais.</p>
      <div className="vt-sec">Psicologia</div>
      {FIELDS.filter((f) => f.group === "psi").map(field)}
      <div className="vt-sec">Como fala</div>
      {FIELDS.filter((f) => f.group === "voz").map(field)}
      <div className="vt-sec">Falas de exemplo <small className="muted">(até 8; frases que só ele diria)</small></div>
      {v.amostras.map((s, i) => (
        <div key={i} className="vt-sample">
          <textarea rows={2} value={s} onChange={(e) => set("amostras", v.amostras.map((x, j) => (j === i ? e.target.value : x)))} onBlur={() => { if (state === "dirty") void save(); }} />
          <button className="cm-ico" title="Tirar" onClick={() => { const a = v.amostras.filter((_, j) => j !== i); setV((x) => ({ ...x, amostras: a })); void api.put(`/entries/${entryId}/voice`, { ...v, amostras: a }).then(() => setState("saved")); }}><IconX size={14} /></button>
        </div>
      ))}
      {v.amostras.length < 8 && <button className="vt-add" onClick={() => set("amostras", [...v.amostras, ""])}><IconPlus size={14} /> Fala de exemplo</button>}
      <div className="vt-foot">
        {state === "saving" && <span className="muted"><IconLoader2 size={13} className="spin" /> salvando…</span>}
        {state === "saved" && <span className="vt-ok"><IconCheck size={13} /> salvo</span>}
        {state === "dirty" && <button className="primary" onClick={() => void save()}>Salvar voz</button>}
        {err && <span className="vt-err">{err}</span>}
      </div>
    </div>
  );
}
