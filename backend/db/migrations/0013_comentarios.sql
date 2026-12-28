-- 0013 — comentários no estilo Google Docs: cada nota do autor vira uma conversa (autor ↔ IA) presa ao trecho.
CREATE TABLE IF NOT EXISTS manuscript_note_messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id     uuid NOT NULL REFERENCES manuscript_notes(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('author', 'ai')),
  text        text NOT NULL DEFAULT '',
  proposals   jsonb NOT NULL DEFAULT '[]'::jsonb,     -- [{titulo, explicacao, texto, applied}] nas respostas da IA
  model       text,
  cost_usd    numeric(10,6),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_note_messages_note ON manuscript_note_messages (note_id, created_at);
