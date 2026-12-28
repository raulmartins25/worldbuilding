-- 0017 — Modo "Claude (chat)": em vez de chamar o OpenRouter, o app deixa cada pedido de IA numa fila,
-- o chat do Claude (com o conector do Loregrid) pega o pedido, responde como aquele agente e o app segue.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS ai_provider text NOT NULL DEFAULT 'openrouter'
  CHECK (ai_provider IN ('openrouter', 'claude_chat'));

CREATE TABLE IF NOT EXISTS ai_handoffs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  agent_key    text NOT NULL DEFAULT '',
  action       text NOT NULL DEFAULT '',
  label        text NOT NULL DEFAULT '',
  messages     jsonb NOT NULL,                 -- [{role, content}] exatamente como iriam para o modelo
  json         boolean NOT NULL DEFAULT false, -- a resposta precisa ser um objeto JSON
  max_tokens   integer,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'answered', 'canceled', 'expired')),
  answer       text,
  error        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  claimed_at   timestamptz,
  answered_at  timestamptz,
  expires_at   timestamptz NOT NULL DEFAULT now() + interval '60 minutes'
);
CREATE INDEX IF NOT EXISTS ai_handoffs_open ON ai_handoffs (status, created_at) WHERE status IN ('pending', 'claimed');
CREATE INDEX IF NOT EXISTS ai_handoffs_by_project ON ai_handoffs (project_id, created_at DESC);
