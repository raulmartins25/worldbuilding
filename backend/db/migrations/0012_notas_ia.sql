-- 0012 — notas do autor para a IA no Manuscrito: trecho marcado + o que a IA deve olhar.
-- "Analisar com IA" transforma cada nota em propostas na Sala de Revisão (review_comments com note_id).
CREATE TABLE IF NOT EXISTS manuscript_notes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_id     uuid NOT NULL REFERENCES manuscript_nodes(id) ON DELETE CASCADE,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  quote       text NOT NULL,                          -- trecho selecionado (para marcar no texto)
  note        text NOT NULL,                          -- o que o autor quer que a IA olhe
  position    integer NOT NULL DEFAULT 0,             -- posição do trecho no texto (para ordenar)
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'analyzed', 'resolved')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_manuscript_notes_node ON manuscript_notes (node_id, position);
ALTER TABLE review_comments ADD COLUMN IF NOT EXISTS note_id uuid REFERENCES manuscript_notes(id) ON DELETE SET NULL;
