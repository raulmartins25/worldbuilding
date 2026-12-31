// Tipos da Criação com o Condutor (espelham as respostas de /projects/:pid/studio).
export interface Option { texto: string; consequencia: string; }
export interface Question { decidindo: string; por_que: string; texto: string; opcoes: Option[]; recomendada: number | null; motivo: string; }
export interface Sample { rotulo: string; como: string; texto: string; }
export interface NameSug { nome: string; nota: string; parecido: boolean; }
export interface Conflict { key: string; section: string; title: string; atual: string; novo: string; resolved?: "manter" | "trocar"; }
export interface Applied { op: string; key: string; title: string; status?: string; itemId?: string; skipped?: string; }
export interface Card {
  pergunta?: Question; amostras?: Sample[]; amostrasTipo?: string; nomes?: NameSug[]; nomesTipo?: string; conflitos?: Conflict[];
  registros?: Applied[]; fase?: { concluida: boolean; fase: string; resumo: string; aprovada?: boolean };
  tarefa?: { id: string | null; kind: string; label: string; error?: string };
  impactos?: string[]; impacto?: string;
}
export interface Msg { id: string; role: "user" | "assistant" | "note"; content: string; card: Card | null; meta: { display?: string; kind?: string; costUsd?: number }; created_at: string; }
export interface PhaseInfo {
  key: string; title: string; goal: string; done: boolean; current: boolean;
  progress: { covered: string[]; total: number; requiredMissing: string[] };
  topics: { key: string; title: string; required: boolean }[];
  materialize: { status: "running" | "done" | "failed"; fichas?: number; relacoes?: number; guide?: boolean; error?: string; stale?: boolean } | null;
}
export interface Overview {
  studio: { id: string; phase: string; phasesDone: string[]; mode: "entrevista" | "proposta"; busy: boolean } | null;
  phases: PhaseInfo[]; counts: Record<string, number>; sections: Record<string, string>;
}
export interface Item {
  id: string; key: string; section: string; title: string; body: string; status: "decidido" | "proposta" | "aberto";
  priority: number | null; blocks: string | null; phase: string | null; decided_by: string | null; supersedes: string | null; updated_at: string;
}
export interface LogRow { id: string; key: string; action: string; before: string | null; after: string | null; actor: "autor" | "condutor"; created_at: string; }
export type SendKind = "text" | "option" | "decide" | "later" | "sample" | "names" | "dictation";
