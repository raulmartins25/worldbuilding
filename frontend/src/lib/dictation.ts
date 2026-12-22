// Ditado grátis do navegador (Web Speech API): fala → texto, em português, ao vivo.
// Funciona no Chrome e no Edge (computador e Android); onde não existir, o botão some.
import { useEffect, useRef, useState } from "react";

type Rec = {
  lang: string; continuous: boolean; interimResults: boolean;
  start: () => void; stop: () => void; abort: () => void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null;
};

function ctor(): (new () => Rec) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const dictationSupported = () => !!ctor();

/** onFinal recebe cada trecho confirmado; interim é o que ainda está sendo reconhecido. */
export function useDictation(onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<Rec | null>(null);
  const cb = useRef(onFinal);
  cb.current = onFinal;

  useEffect(() => () => rec.current?.abort(), []);

  function start() {
    const C = ctor();
    if (!C) { setError("Seu navegador não tem ditado. Use o Chrome ou o Edge."); return; }
    setError(null);
    const r = new C();
    r.lang = "pt-BR"; r.continuous = true; r.interimResults = true;
    r.onresult = (e) => {
      let tmp = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) cb.current(res[0].transcript.trim());
        else tmp += res[0].transcript;
      }
      setInterim(tmp);
    };
    r.onerror = (e) => {
      setError(e.error === "not-allowed" ? "Permita o uso do microfone para ditar." : e.error === "no-speech" ? "Não ouvi nada. Tente de novo." : `Ditado parou (${e.error}).`);
    };
    r.onend = () => { setListening(false); setInterim(""); };
    rec.current = r;
    try { r.start(); setListening(true); } catch { setListening(false); }
  }
  function stop() { rec.current?.stop(); }

  return { listening, interim, error, start, stop, toggle: () => (listening ? stop() : start()), supported: dictationSupported() };
}
