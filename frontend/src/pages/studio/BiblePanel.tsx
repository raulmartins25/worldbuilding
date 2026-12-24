// Painel da bíblia ao lado do chat: o que está decidido, proposto e em aberto, por seção; as pendências por prioridade;
// e o histórico de decisões. O autor aprova, edita, reabre ou arquiva cada item aqui.
import { useMemo, useState } from "react";
import { IconCheck, IconX, IconPencil, IconArrowBackUp, IconArchive, IconMessageCircle, IconClock } from "@tabler/icons-react";
import type { Item, LogRow } from "./types";

type Action = "aprovar" | "recusar" | "desfazer" | "reabrir" | "arquivar" | "editar" | "decidir";
const STATUS_LABEL = { decidido: "Decidido", proposta: "Proposta", aberto: "Em aberto" } as const;
const ACTION_LABEL: Record<string, string> = {
  decidido: "decidiu", proposto: "propôs", aberto: "deixou em aberto", alterado: "alterou", arquivado: "arquivou", aprovado: "aprovou",
  recusado: "recusou", desfeito: "desfez", editado: "editou", mantido: "manteve",
};

function ItemRow({ it, onAct, onAsk }: { it: Item; onAct: (id: string, a: Action, body?: string) => Promise<void>; onAsk: (text: string) => void }) {
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState(it.body);
  const [open, setOpen] = useState(false);
  const save = async (a: Action) => { await onAct(it.id, a, text.trim()); setEdit(false); };
  return (
    <div className={`st-item s-${it.status}`}>
      <div className="st-item-head" onClick={() => setOpen(!open)}>
        <span className={`st-badge s-${it.status}`}>{STATUS_LABEL[it.status]}{it.status === "aberto" && it.priority ? ` · ${it.priority}` : ""}</span>
        <b className="grow">{it.title}</b>
      </div>
      {edit ? (
        <div className="st-item-edit">
          <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          <div className="st-item-acts">
            <button className="primary" disabled={!text.trim()} onClick={() => void save(it.status === "aberto" ? "decidir" : "editar")}><IconCheck size={13} /> {it.status === "aberto" ? "Decidir" : "Salvar"}</button>
            <button onClick={() => { setEdit(false); setText(it.body); }}>Cancelar</button>
          </div>
        </div>
      ) : (
        <>
          {it.body && <div className={`st-item-body${open ? " open" : ""}`} onClick={() => setOpen(!open)}>{it.body}</div>}
          {it.status === "aberto" && it.blocks && <div className="st-item-blocks">Trava: {it.blocks}</div>}
          <div className="st-item-acts">
            {it.status === "proposta" && <>
              <button className="primary" onClick={() => void onAct(it.id, "aprovar")}><IconCheck size={12} /> Aprovar</button>
              <button onClick={() => setEdit(true)}><IconPencil size={12} /> Ajustar</button>
              <button onClick={() => void onAct(it.id, "recusar")}><IconX size={12} /> Recusar</button>
            </>}
            {it.status === "decidido" && <>
              <button onClick={() => setEdit(true)}><IconPencil size={12} /> Editar</button>
              <button onClick={() => void onAct(it.id, "reabrir")} title="Volta a ser pergunta em aberto"><IconArrowBackUp size={12} /> Reabrir</button>
              <button onClick={() => void onAct(it.id, "arquivar")} title="Deixa de valer (fica no histórico)"><IconArchive size={12} /></button>
            </>}
            {it.status === "aberto" && <>
              <button className="primary" onClick={() => onAsk(`Vamos resolver agora a pendência: ${it.title}.`)}><IconMessageCircle size={12} /> Resolver no chat</button>
              <button onClick={() => setEdit(true)}><IconPencil size={12} /> Responder aqui</button>
            </>}
          </div>
        </>
      )}
    </div>
  );
}

export function BiblePanel({ items, log, sections, onAct, onAsk }: {
  items: Item[]; log: LogRow[]; sections: Record<string, string>;
  onAct: (id: string, a: Action, body?: string) => Promise<void>; onAsk: (text: string) => void;
}) {
  const [tab, setTab] = useState<"biblia" | "pendencias" | "historico">("biblia");
  const [filter, setFilter] = useState<"todos" | "proposta">("todos");
  const open = useMemo(() => items.filter((i) => i.status === "aberto").sort((a, b) => (a.priority ?? 3) - (b.priority ?? 3)), [items]);
  const props = items.filter((i) => i.status === "proposta").length;
  const grouped = useMemo(() => {
    const list = items.filter((i) => i.status !== "aberto" && (filter === "todos" || i.status === filter));
    return Object.keys(sections).map((s) => ({ key: s, title: sections[s], items: list.filter((i) => i.section === s) })).filter((g) => g.items.length);
  }, [items, sections, filter]);
  const titleOf = (key: string) => items.find((i) => i.key === key)?.title ?? key;

  return (
    <aside className="st-bible">
      <div className="st-tabs" role="tablist">
        <button className={tab === "biblia" ? "on" : ""} onClick={() => setTab("biblia")}>Bíblia</button>
        <button className={tab === "pendencias" ? "on" : ""} onClick={() => setTab("pendencias")}>Pendências{open.length ? <span className="st-count">{open.length}</span> : null}</button>
        <button className={tab === "historico" ? "on" : ""} onClick={() => setTab("historico")}>Decisões</button>
      </div>
      <div className="st-bible-body">
        {tab === "biblia" && (
          <>
            {props > 0 && (
              <div className="st-filter">
                <button className={filter === "todos" ? "on" : ""} onClick={() => setFilter("todos")}>Tudo</button>
                <button className={filter === "proposta" ? "on" : ""} onClick={() => setFilter("proposta")}>Só propostas ({props})</button>
              </div>
            )}
            {!grouped.length && <p className="muted st-small">A bíblia começa vazia. Cada decisão sua na conversa aparece aqui, com o selo do status.</p>}
            {grouped.map((g) => (
              <section key={g.key} className="st-sec">
                <h4>{g.title}</h4>
                {g.items.map((it) => <ItemRow key={it.id} it={it} onAct={onAct} onAsk={onAsk} />)}
              </section>
            ))}
          </>
        )}
        {tab === "pendencias" && (
          <>
            <p className="muted st-small">Perguntas em aberto, da que trava a escrita primeiro (1) à que pode esperar (3).</p>
            {!open.length && <p className="muted st-small"><IconClock size={13} /> Nenhuma pendência.</p>}
            {open.map((it) => <ItemRow key={it.id} it={it} onAct={onAct} onAsk={onAsk} />)}
          </>
        )}
        {tab === "historico" && (
          <div className="st-log">
            {!log.length && <p className="muted st-small">Nenhuma decisão ainda.</p>}
            {log.map((l) => (
              <div key={l.id} className="st-log-row">
                <span className="muted">{new Date(l.created_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>
                <span><b>{l.actor === "autor" ? "Você" : "Condutor"}</b> {ACTION_LABEL[l.action] ?? l.action} <i>{titleOf(l.key)}</i></span>
                {l.action === "alterado" && l.before && <span className="st-log-diff"><s>{l.before.slice(0, 160)}</s> → {(l.after ?? "").slice(0, 160)}</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
