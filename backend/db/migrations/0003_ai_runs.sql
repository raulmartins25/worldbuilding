-- 0003 — registro de uso dos agentes de IA (modelo, tokens e custo em US$ de cada chamada)

CREATE TABLE ai_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  agent_key   text NOT NULL,
  action      text,
  model       text NOT NULL,
  tokens_in   integer NOT NULL DEFAULT 0,
  tokens_out  integer NOT NULL DEFAULT 0,
  cost_usd    numeric(12, 6) NOT NULL DEFAULT 0,
  ok          boolean NOT NULL DEFAULT true,
  ms          integer,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_ai_runs_project ON ai_runs (project_id, created_at DESC);
