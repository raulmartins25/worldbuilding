export type MKind = "part" | "chapter" | "scene";
export type MStatus = "idea" | "draft" | "revision" | "final";

export interface Book { id: string; title: string; subtitle: string | null; position: number; }

export interface MNode {
  id: string; bookId: string; parentId: string | null; kind: MKind; title: string; position: number;
  status: MStatus; summary: string | null; wordCount: number; wordTarget: number | null;
  povEntryId: string | null; locationEntryId: string | null; storyTime: string | null; updatedAt: string;
}
export interface MNodeFull extends MNode { body: unknown; notes: string | null; }

export interface MVersion { id: string; label: string | null; auto: boolean; wordCount: number; createdAt: string; }

export const KIND_LABEL: Record<MKind, string> = { part: "Parte", chapter: "Capítulo", scene: "Cena" };
export const NEW_LABEL: Record<MKind, string> = { part: "Nova parte", chapter: "Novo capítulo", scene: "Nova cena" };

export const STATUS_META: Record<MStatus, { label: string; color: string }> = {
  idea: { label: "Ideia", color: "#868E96" },
  draft: { label: "Rascunho", color: "#378ADD" },
  revision: { label: "Revisão", color: "#BA7517" },
  final: { label: "Final", color: "#0F6E56" },
};

// quem pode ficar dentro de quem (null = direto no livro)
export const ALLOWED_PARENT: Record<MKind, (MKind | null)[]> = {
  part: [null],
  chapter: [null, "part"],
  scene: ["chapter"],
};
export const CHILD_KIND: Partial<Record<MKind, MKind>> = { part: "chapter", chapter: "scene" };

export function childrenOf(nodes: MNode[], bookId: string, parentId: string | null): MNode[] {
  return nodes
    .filter((n) => n.bookId === bookId && n.parentId === parentId)
    .sort((a, b) => a.position - b.position);
}

// total de palavras de um nó e de tudo que está dentro dele
export function totalWords(nodes: MNode[], id: string): number {
  const self = nodes.find((n) => n.id === id);
  const kids = nodes.filter((n) => n.parentId === id);
  return (self?.wordCount ?? 0) + kids.reduce((s, k) => s + totalWords(nodes, k.id), 0);
}

export const countWords = (t: string) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

export const fmt = (n: number) => n.toLocaleString("pt-BR");
export const when = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay ? `hoje, ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
    : d.toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};
