// Abas "Sentidos" (lugares e regiões) e "Custo e limites" (magia, itens, espécies…): campos curtos que o Escritor,
// o Arquiteto e o revisor de Regras do mundo recebem sempre que a ficha entra em cena.
import { useEffect, useState } from "react";
import { IconCheck, IconLoader2 } from "@tabler/icons-react";
import { api } from "../../lib/api";

interface Field { k: string; label: string; ph: string; rows?: number; sec?: string }
interface Spec { path: string; key: string; intro: string; save: string; fields: Field[] }

export const SENSES_SPEC: Spec = {
  path: "senses", key: "senses", save: "Salvar sentidos",
  intro: "O Escritor usa isto para ancorar a cena no lugar (um ou dois detalhes por vez), e o Arquiteto para preencher os sentidos do roteiro. Prefira o concreto e o que só este lugar tem.",
  fields: [
    { k: "visao", label: "O que se vê", ph: "telhados de ardósia, roupas penduradas entre as janelas, lama cinza", sec: "Os cinco sentidos" },
    { k: "sons", label: "O que se ouve", ph: "sinos de barco, gaivotas, martelos do estaleiro desde cedo" },
    { k: "cheiros", label: "Cheiros", ph: "alcatrão, peixe salgado, fumaça de turfa" },
    { k: "texturas", label: "Toque e textura", ph: "corrimãos pegajosos de sal, pedras lisas e escorregadias" },
    { k: "gostos", label: "Gosto", ph: "sal na boca o tempo todo; cerveja azeda das tavernas" },
    { k: "luz", label: "Luz e clima ao longo do dia", ph: "neblina até o meio-dia; fim de tarde alaranjado; noites sem lua por causa da fumaça", rows: 2, sec: "Vida do lugar" },
    { k: "vida", label: "Quem circula e quando", ph: "estivadores de madrugada, mercado até as dez, guarda dupla à noite", rows: 2 },
    { k: "perigos", label: "Perigos", ph: "maré que sobe rápido no cais baixo; gangues da ponte velha" },
    { k: "detalhe", label: "Detalhe que só este lugar tem", ph: "o sino rachado que toca sozinho quando o vento vira" },
    { k: "evitar", label: "Ao descrever, evite", ph: "\"cheiro de maresia\", \"movimentado e caótico\"" },
    { k: "vocabulario", label: "Fala local", ph: "saudação \"maré boa\"; chamam estrangeiro de \"seco\"; medem distância em \"remadas\"; xingam com \"lodo\"", rows: 2, sec: "Como se fala aqui" },
  ],
};

export const MECHANICS_SPEC: Spec = {
  path: "mechanics", key: "mechanics", save: "Salvar custo e limites",
  intro: "O Escritor mostra o custo e os sinais sempre que esta regra entra em cena, e o revisor de Regras do mundo aponta quando o texto passa do limite. Regras com custo claro evitam soluções fáceis demais.",
  fields: [
    { k: "efeito", label: "O que faz", ph: "redesenha um trecho da cidade no mapa e ele muda de verdade", rows: 2, sec: "Como funciona" },
    { k: "custo", label: "Custo", ph: "uma memória do usuário por traço; quanto maior a mudança, mais antiga a memória", rows: 2 },
    { k: "limite", label: "Limite", ph: "nada vivo; no máximo uma rua por noite; não funciona longe do mapa original", rows: 2 },
    { k: "excecoes", label: "Exceções", ph: "na noite do eclipse o custo é pago por quem estiver mais perto" },
    { k: "sinais", label: "Como aparece na prosa", ph: "tinta que esfria a mão; o usuário esquece nomes no meio da frase", rows: 2, sec: "Na história" },
    { k: "quem_pode", label: "Quem pode usar", ph: "só quem nasceu na cidade e foi treinado pela guilda" },
    { k: "consequencia", label: "Se abusar ou quebrar", ph: "a pessoa esquece quem é; a rua apagada vira névoa" },
    { k: "nunca", label: "O que ela NUNCA permite", ph: "trazer alguém de volta; mudar o passado; ler pensamentos" },
  ],
};

export function SpecTab({ entryId, spec }: { entryId: string; spec: Spec }) {
  const empty = Object.fromEntries(spec.fields.map((f) => [f.k, ""])) as Record<string, string>;
  const [v, setV] = useState<Record<string, string>>(empty);
  const [state, setState] = useState<"loading" | "idle" | "dirty" | "saving" | "saved" | "error">("loading");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setState("loading");
    api.get<Record<string, Record<string, string> | null>>(`/entries/${entryId}/${spec.path}`)
      .then((r) => { if (live) { const d = r[spec.key] ?? {}; setV(Object.fromEntries(spec.fields.map((f) => [f.k, String(d[f.k] ?? "")]))); setState("idle"); } })
      .catch((e) => { if (live) { setErr(String(e?.message ?? e)); setState("error"); } });
    return () => { live = false; };
  }, [entryId, spec]);

  async function save() {
    setState("saving"); setErr(null);
    try { await api.put(`/entries/${entryId}/${spec.path}`, v); setState("saved"); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); setState("error"); }
  }

  if (state === "loading") return <p className="muted" style={{ fontSize: 13 }}>Carregando…</p>;
  const filled = spec.fields.filter((f) => v[f.k]?.trim()).length;
  return (
    <div className="vt">
      <p className="muted vt-intro">{spec.intro}</p>
      {spec.fields.map((f) => (
        <div key={f.k}>
          {f.sec && <div className="vt-sec">{f.sec}</div>}
          <label className="vt-field">
            <span>{f.label}</span>
            <textarea rows={f.rows ?? 1} value={v[f.k]} placeholder={f.ph}
              onChange={(e) => { const val = e.target.value; setV((x) => ({ ...x, [f.k]: val })); setState("dirty"); }}
              onBlur={() => { if (state === "dirty") void save(); }} />
          </label>
        </div>
      ))}
      <div className="vt-foot">
        <span className="muted">{filled} de {spec.fields.length} preenchidos</span>
        {state === "saving" && <span className="muted"><IconLoader2 size={13} className="spin" /> salvando…</span>}
        {state === "saved" && <span className="vt-ok"><IconCheck size={13} /> salvo</span>}
        {state === "dirty" && <button className="primary" onClick={() => void save()}>{spec.save}</button>}
        {err && <span className="vt-err">{err}</span>}
      </div>
    </div>
  );
}
