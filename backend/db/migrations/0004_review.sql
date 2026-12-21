-- 0004 — Sala de Revisão: rodadas de revisão de um capítulo/cena e os comentários de cada agente

CREATE TABLE review_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_id      uuid NOT NULL REFERENCES manuscript_nodes(id) ON DELETE CASCADE,
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  status       text NOT NULL DEFAULT 'running',          -- running | done | failed
  agents       jsonb NOT NULL DEFAULT '[]',               -- [{key, status, model, count, costUsd, ms, error}]
  word_count   integer NOT NULL DEFAULT 0,
  cost_usd     numeric(12, 6) NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);
CREATE INDEX idx_review_runs_node ON review_runs (node_id, created_at DESC);

CREATE TABLE review_comments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id      uuid NOT NULL REFERENCES review_runs(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_id     uuid NOT NULL REFERENCES manuscript_nodes(id) ON DELETE CASCADE,
  agent_key   text NOT NULL,
  severity    text NOT NULL DEFAULT 'media',              -- baixa | media | alta
  category    text,
  quote       text,                                       -- trecho exato do texto (para marcar no editor)
  message     text NOT NULL,
  suggestion  text,                                       -- reescrita proposta para o trecho (opcional)
  anchored    boolean NOT NULL DEFAULT true,              -- o trecho foi encontrado no texto revisado?
  position    integer NOT NULL DEFAULT 0,                 -- posição do trecho no texto (para ordenar)
  status      text NOT NULL DEFAULT 'open',               -- open | applied | dismissed | resolved
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_review_comments_run ON review_comments (run_id, position);
CREATE INDEX idx_review_comments_node ON review_comments (node_id, status);
