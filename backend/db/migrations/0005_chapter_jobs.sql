-- 0005 — Próximo capítulo: cada trabalho guarda briefing, plano, rascunho, revisão, versão final e a proposta do Arquivista

CREATE TABLE chapter_jobs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  book_id        uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  after_node_id  uuid REFERENCES manuscript_nodes(id) ON DELETE SET NULL,
  status         text NOT NULL DEFAULT 'planning',   -- planning | plan_ready | writing | ready | approved | discarded | failed
  step           text,                               -- o que está acontecendo agora (texto curto)
  brief          jsonb NOT NULL DEFAULT '{}',
  plan           jsonb,
  draft          text,
  final          text,
  editor_notes   text,
  review         jsonb NOT NULL DEFAULT '[]',        -- observações dos revisores sobre o rascunho
  progress       jsonb NOT NULL DEFAULT '[]',        -- [{key, label, status, model, costUsd, error}]
  archive        jsonb,                              -- {status, proposal, applied, error}
  node_id        uuid REFERENCES manuscript_nodes(id) ON DELETE SET NULL,
  cost_usd       numeric(12, 6) NOT NULL DEFAULT 0,
  error          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_chapter_jobs_project ON chapter_jobs (project_id, created_at DESC);
