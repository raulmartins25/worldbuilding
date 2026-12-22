-- 0007 — Fundação do livro (criar do zero): a entrevista guiada e o que ela já gerou

CREATE TABLE foundations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  depth       jsonb NOT NULL DEFAULT '{}',      -- modo por etapa: {"mundo":"completo", ...} (padrão rápido)
  extra_cast  jsonb NOT NULL DEFAULT '[]',      -- papéis extras do elenco: ["Irmã do protagonista", ...]
  structure   text,                             -- chave da estrutura narrativa escolhida
  data        jsonb NOT NULL DEFAULT '{}',      -- {builds:{etapa:{status,...}}, storyline, momentos, outline, review, recommendation}
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE foundation_answers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  foundation_id  uuid NOT NULL REFERENCES foundations(id) ON DELETE CASCADE,
  stage          text NOT NULL,
  qkey           text NOT NULL,
  question       text NOT NULL,
  why            text,
  kind           text NOT NULL DEFAULT 'core',  -- core | followup
  options        jsonb NOT NULL DEFAULT '[]',   -- todas as opções já mostradas
  choice         text,                          -- a resposta final
  source         text,                          -- option | mix | surprise | text | dictation | ai_edit
  recommended    jsonb,                         -- opção que a IA recomenda: {text, motivo}
  ai_comment     jsonb,                         -- último comentário da IA sobre a resposta
  status         text NOT NULL DEFAULT 'pending', -- pending | answered | later
  position       integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (foundation_id, stage, qkey)
);
CREATE INDEX idx_foundation_answers ON foundation_answers (foundation_id, stage, position);
