-- 0010 — Regras aprendidas com as correções do autor e propagação de mudanças da bíblia.

CREATE TABLE style_rules (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rule         text NOT NULL,
  scope        text NOT NULL DEFAULT 'geral' CHECK (scope IN ('geral', 'personagem', 'cena')),
  scope_value  text NOT NULL DEFAULT '',        -- nome do personagem ou tipo de cena (luta, diálogo, descrição…)
  intensity    text NOT NULL DEFAULT 'com_medida' CHECK (intensity IN ('sempre', 'com_medida')),
  wrong        text NOT NULL DEFAULT '',
  right_text   text NOT NULL DEFAULT '',
  why          text NOT NULL DEFAULT '',
  source       text NOT NULL DEFAULT 'autor',   -- autor | edicao | condutor
  status       text NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa', 'proposta', 'desativada')),
  bible_key    text,                            -- quando veio de um item estilo.regra.* da bíblia
  node_id      uuid REFERENCES manuscript_nodes(id) ON DELETE SET NULL,   -- capítulo de onde a edição veio
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX style_rules_by_project ON style_rules (project_id, status);
CREATE UNIQUE INDEX style_rules_bible_key ON style_rules (project_id, bible_key) WHERE bible_key IS NOT NULL;

CREATE TABLE change_impacts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_key    text NOT NULL,
  title       text NOT NULL,
  before      text NOT NULL DEFAULT '',
  after       text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'running',   -- running | done | failed
  result      jsonb,                             -- {itens:[{tipo, ref, titulo, trecho, problema, correcao, estado}]}
  cost_usd    numeric(12, 6) NOT NULL DEFAULT 0,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX change_impacts_by_project ON change_impacts (project_id, created_at DESC);
