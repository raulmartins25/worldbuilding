-- 0014 — voz e vícios de IA: perfil de voz por personagem, banco de trechos-modelo e palavras banidas.
CREATE TABLE IF NOT EXISTS character_voices (
  entry_id     uuid PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  desejo       text NOT NULL DEFAULT '',   -- o que acha que quer
  necessidade  text NOT NULL DEFAULT '',   -- o que precisa para mudar (não sabe)
  medo         text NOT NULL DEFAULT '',
  falha        text NOT NULL DEFAULT '',   -- falha fatal
  registro     text NOT NULL DEFAULT '',   -- culto, popular, militar, arcaico…
  frases       text NOT NULL DEFAULT '',   -- tamanho e ritmo das frases
  vocabulario  text NOT NULL DEFAULT '',   -- palavras e expressões típicas
  evita        text NOT NULL DEFAULT '',   -- o que nunca diz / evita dizer
  cacoetes     text NOT NULL DEFAULT '',   -- tiques de fala orgânicos
  amostras     jsonb NOT NULL DEFAULT '[]',-- falas de exemplo
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_character_voices_project ON character_voices (project_id);

CREATE TABLE IF NOT EXISTS style_samples (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title         text NOT NULL DEFAULT '',
  scene_type    text NOT NULL DEFAULT 'geral' CHECK (scene_type IN ('geral', 'dialogo', 'acao', 'introspeccao', 'ambiente', 'tensao')),
  pov_entry_id  uuid REFERENCES entries(id) ON DELETE SET NULL,
  excerpt       text NOT NULL,
  why           text NOT NULL DEFAULT '',  -- o que a IA deve imitar ali
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_style_samples_project ON style_samples (project_id, active);

CREATE TABLE IF NOT EXISTS style_banned_terms (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  term        text NOT NULL,
  is_regex    boolean NOT NULL DEFAULT false,
  category    text NOT NULL DEFAULT 'vicio_ia' CHECK (category IN ('vicio_ia', 'cliche', 'anacronismo', 'muleta_dialogo', 'outro')),
  hint        text NOT NULL DEFAULT '',  -- o que fazer no lugar
  severity    text NOT NULL DEFAULT 'avisar' CHECK (severity IN ('avisar', 'bloquear')),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_style_banned_terms ON style_banned_terms (project_id, lower(term));
