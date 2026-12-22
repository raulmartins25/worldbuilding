// Cartão de uma pergunta da Fundação: opções da IA, outras opções, misturar, surpresa, resposta própria com ditado.
import { useEffect, useRef, useState } from "react";
import {
  IconRefresh, IconArrowsShuffle, IconSparkles, IconMicrophone, IconPlayerStop, IconClock, IconCheck, IconLoader2, IconAlertTriangle, IconStarFilled, IconMessage2,
} from "@tabler/icons-react";
import { api, ApiError } from "../../lib/api";
import { useDictation } from "../../lib/dictation";

export interface FQ {
  key: string; q: string; why: string; type?: "choice" | "text" | "names"; kind: string;
  answer: { choice: string | null; status: string; options: string[]; source: string | null; recommended?: Rec | null; ai_comment?: AiComment | null } | null;
}
interface Rec { text: string; motivo: string; }
interface AiComment { draft: string; combina: "alta" | "media" | "baixa"; comentario: string; alertas: string[]; versao_sugerida: string; }
type Source = "option" | "mix" | "surprise" | "text" | "dictation" | "ai_edit";
const COMBINA: Record<string, string> = { alta: "combina bem com o livro", media: "combina em parte", baixa: "conflita com o que já foi decidido" };

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error)?.message ?? String(e));
export function splitRole(q: string) {
  const m = q.match(/^\[([^\]]+)\]\s*(.*)$/s);
  return m ? { role: m[1], text: m[2] } : { role: null, text: q };
}

export function QuestionCard({ projectId, stage, question, onSaved, clashWith }: {
  projectId: string; stage: string; question: FQ; onSaved: (advance: boolean) => void; clashWith?: (name: string) => string | null;
}) {
  const isText = question.type === "text";
  const [opts, setOpts] = useState<string[]>(() => (question.answer?.options ?? []).slice(-5));
  const [batch, setBatch] = useState<Source>("option");
  const [shown, setShown] = useState<string[]>(question.answer?.options ?? []);
  const [mix, setMix] = useState<string[]>([]);
  const [draft, setDraft] = useState(question.answer?.choice ?? "");
  const [src, setSrc] = useState<Source>((question.answer?.source as Source) ?? "text");
  const [loading, setLoading] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [rec, setRec] = useState<Rec | null>(question.answer?.recommended ?? null);
  const [comment, setComment] = useState<AiComment | null>(question.answer?.ai_comment ?? null);
  const [commenting, setCommenting] = useState(false);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const dict = useDictation((t) => { setDraft((d) => (d.trim() ? `${d.trim()} ${t}` : t)); setSrc("dictation"); });
  const { role, text } = splitRole(question.q);

  async function fetchOpts(mode: { exclude?: string[]; mix?: [string, string]; surprise?: boolean }, label: string, kind: Source) {
    setLoading(label); setErr(null);
    try {
      const r = await api.post<{ options: string[]; recommended: Rec | null }>(`/projects/${projectId}/foundation/options`, { stage, qkey: question.key, ...mode });
      setOpts(r.options); setRec(r.recommended ?? null); setBatch(kind); setShown((s) => [...new Set([...s, ...r.options])]); setMix([]);
    } catch (e) { setErr(errMsg(e)); } finally { setLoading(null); }
  }

  // abre a pergunta: se ainda não há opções, pede as primeiras
  useEffect(() => {
    if (!isText && !(question.answer?.options?.length)) void fetchOpts({}, "Pensando nas opções…", "option");
  }, [question.key]); // eslint-disable-line react-hooks/exhaustive-deps

  function pick(o: string) {
    setDraft(o); setSrc(batch);
    window.setTimeout(() => boxRef.current?.focus(), 0);
  }
  async function askComment() {
    setCommenting(true); setErr(null);
    try { setComment((await api.post<{ comment: AiComment }>(`/projects/${projectId}/foundation/comment`, { stage, qkey: question.key, draft })).comment); }
    catch (e) { setErr(errMsg(e)); } finally { setCommenting(false); }
  }
  async function save(status: "answered" | "later") {
    setSaving(true); setErr(null);
    try {
      const source: Source = status === "answered" ? (opts.includes(draft.trim()) ? batch : src === "ai_edit" || src === "dictation" || src === "text" ? src : batch) : "text";
      await api.put(`/projects/${projectId}/foundation/answer`, { stage, qkey: question.key, choice: status === "answered" ? draft : (draft || null), source, status });
      onSaved(true);
    } catch (e) { setErr(errMsg(e)); } finally { setSaving(false); }
  }

  const clash = question.type === "names" && draft.trim() && clashWith ? clashWith(draft.split(/\s+—\s+/)[0]) : null;
  return (
    <div className="fq-card">
      <div className="fq-head">
        {role && <span className="fq-role">{role}</span>}
        {question.kind === "followup" && <span className="fq-role extra">aprofundamento</span>}
        {question.answer?.status === "later" && <span className="fq-role later">decidir depois</span>}
      </div>
      <h3 className="fq-q">{text}</h3>
      {question.why && <p className="fq-why">{question.why}</p>}

      {!isText && (
        <>
          {loading && <div className="fq-loading"><IconLoader2 size={16} className="spin" /> {loading}</div>}
          {!loading && opts.length > 0 && (
            <div className="fq-opts">
              {opts.map((o, i) => (
                <div key={o} className={`fq-opt${draft.trim() === o ? " on" : ""}${rec?.text === o ? " rec" : ""}`} onClick={() => pick(o)} role="button" tabIndex={0}
                  onKeyDown={(e) => { if (e.key === "Enter") pick(o); }}>
                  <span className="fq-opt-n">{i + 1}</span>
                  <span className="fq-opt-t">
                    {rec?.text === o && <span className="fq-rec-badge"><IconStarFilled size={11} /> Recomendada</span>}
                    {o}
                    {rec?.text === o && rec.motivo && <span className="fq-rec-why">{rec.motivo}</span>}
                  </span>
                  <label className="fq-mix" onClick={(e) => e.stopPropagation()} title="Marque duas para misturar">
                    <input type="checkbox" checked={mix.includes(o)} disabled={!mix.includes(o) && mix.length >= 2}
                      onChange={() => setMix((m) => (m.includes(o) ? m.filter((x) => x !== o) : [...m, o]))} />
                  </label>
                </div>
              ))}
            </div>
          )}
          <div className="fq-tools">
            <button disabled={!!loading} onClick={() => void fetchOpts({ exclude: shown }, "Buscando ideias diferentes…", "option")}><IconRefresh size={14} /> Outras opções</button>
            <button disabled={!!loading || mix.length !== 2} onClick={() => void fetchOpts({ mix: [mix[0], mix[1]] }, "Misturando…", "mix")} title="Marque duas opções (caixinha à direita)">
              <IconArrowsShuffle size={14} /> Misturar{mix.length ? ` (${mix.length}/2)` : ""}
            </button>
            <button disabled={!!loading} onClick={() => void fetchOpts({ surprise: true, exclude: shown }, "Preparando uma surpresa…", "surprise")}><IconSparkles size={14} /> Me surpreenda</button>
          </div>
        </>
      )}

      <div className="fq-answer">
        <div className="fq-answer-label">{isText ? "Sua resposta" : "Sua resposta (escolha uma opção acima ou escreva/fale a sua)"}</div>
        <div className="fq-box">
          <textarea ref={boxRef} rows={isText ? 6 : 3} value={draft} maxLength={12000}
            placeholder={isText ? "Escreva ou clique no microfone e fale…" : "Ou escreva a sua…"}
            onChange={(e) => { setDraft(e.target.value); setSrc(opts.includes(e.target.value.trim()) ? batch : src === "dictation" ? "dictation" : "text"); }}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && draft.trim()) void save("answered"); }} />
          {dict.supported && (
            <button className={`fq-mic${dict.listening ? " on" : ""}`} onClick={dict.toggle} title={dict.listening ? "Parar ditado" : "Ditar (fale em português)"}>
              {dict.listening ? <IconPlayerStop size={18} /> : <IconMicrophone size={18} />}
            </button>
          )}
        </div>
        {dict.listening && <div className="fq-interim">🎙 ouvindo… {dict.interim}</div>}
        {dict.error && <div className="fq-warn">{dict.error}</div>}
        {clash && <div className="fq-warn"><IconAlertTriangle size={14} /> Parecido demais com “{clash}”. Leitores podem confundir os dois.</div>}
        {comment && (
          <div className={`fq-comment c-${comment.combina}`}>
            <div className="fq-comment-head"><IconMessage2 size={14} /> <b>Comentário da IA</b> <span className="fq-comment-fit">{COMBINA[comment.combina]}</span>
              {comment.draft.trim() !== draft.trim() && <span className="muted"> · sobre uma versão anterior da resposta</span>}
              <span className="grow" /><button className="nc-icon" onClick={() => setComment(null)} title="Fechar">×</button></div>
            <p>{comment.comentario}</p>
            {comment.alertas.length > 0 && <ul>{comment.alertas.map((a) => <li key={a}>{a}</li>)}</ul>}
            {comment.versao_sugerida && (
              <div className="fq-comment-sug">
                <span className="muted">Versão sugerida (mantém a sua ideia):</span>
                <p>{comment.versao_sugerida}</p>
                <button onClick={() => { setDraft(comment.versao_sugerida); setSrc("ai_edit"); }} disabled={draft.trim() === comment.versao_sugerida.trim()}>
                  <IconCheck size={14} /> Usar esta versão
                </button>
              </div>
            )}
          </div>
        )}
        {err && <div className="fq-err"><IconAlertTriangle size={14} /> {err}</div>}
        <div className="fq-actions">
          <button className="primary" disabled={saving || !draft.trim()} onClick={() => void save("answered")}>
            {saving ? <IconLoader2 size={15} className="spin" /> : <IconCheck size={15} />} Confirmar resposta
          </button>
          <button disabled={commenting || draft.trim().length < 2} onClick={() => void askComment()} title="A IA comenta a sua resposta: o que funciona, conflitos com o que já foi decidido e uma versão melhorada">
            {commenting ? <IconLoader2 size={15} className="spin" /> : <IconMessage2 size={15} />} Comentar minha resposta
          </button>
          <button disabled={saving} onClick={() => void save("later")} title="Fica como pendência; dá para voltar depois"><IconClock size={15} /> Decidir depois</button>
          <span className="muted fq-hint">Ctrl+Enter confirma</span>
        </div>
      </div>
    </div>
  );
}
