-- 0002 — Manuscrito (livros → partes → capítulos → cenas), versões, apelidos das fichas e agentes por mundo.

-- apelidos / outros nomes de uma ficha (usados no reconhecimento automático de nomes no texto)
ALTER TABLE entries ADD COLUMN IF NOT EXISTS aliases text[] NOT NULL DEFAULT '{}';

-- guia de estilo do mundo (lido por todos os agentes) e marca de manuscrito já iniciado
ALTER TABLE projects ADD COLUMN IF NOT EXISTS style_guide text;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS manuscript_initialized boolean NOT NULL DEFAULT false;

CREATE TYPE manuscript_kind AS ENUM ('part', 'chapter', 'scene');
CREATE TYPE manuscript_status AS ENUM ('idea', 'draft', 'revision', 'final');

CREATE TABLE books (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title       text NOT NULL,
  subtitle    text,
  position    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_books_project ON books (project_id, position);
CREATE TRIGGER trg_books_updated BEFORE UPDATE ON books
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE manuscript_nodes (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id         uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  book_id            uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  parent_id          uuid REFERENCES manuscript_nodes(id) ON DELETE CASCADE,
  kind               manuscript_kind NOT NULL,
  title              text NOT NULL DEFAULT '',
  position           integer NOT NULL DEFAULT 0,
  status             manuscript_status NOT NULL DEFAULT 'draft',
  summary            text,
  notes              text,
  body               jsonb NOT NULL DEFAULT '{}',
  body_text          text NOT NULL DEFAULT '',
  word_count         integer NOT NULL DEFAULT 0,
  word_target        integer,
  pov_entry_id       uuid REFERENCES entries(id) ON DELETE SET NULL,
  location_entry_id  uuid REFERENCES entries(id) ON DELETE SET NULL,
  story_time         text,
  legacy_entry_id    uuid UNIQUE REFERENCES entries(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX idx_mnodes_tree ON manuscript_nodes (book_id, parent_id, position);
CREATE INDEX idx_mnodes_project ON manuscript_nodes (project_id);
CREATE INDEX idx_mnodes_text ON manuscript_nodes USING gin (to_tsvector('simple', body_text));
CREATE TRIGGER trg_mnodes_updated BEFORE UPDATE ON manuscript_nodes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- histórico: fotografias do texto (automáticas a cada ~10 min de edição, ou manuais)
CREATE TABLE manuscript_versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id     uuid NOT NULL REFERENCES manuscript_nodes(id) ON DELETE CASCADE,
  body        jsonb NOT NULL,
  word_count  integer NOT NULL DEFAULT 0,
  label       text,
  auto        boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_mversions_node ON manuscript_versions (node_id, created_at DESC);

-- agentes de IA por mundo: só guarda o que o autor mudou; o padrão vive no código (lib/agents.ts)
CREATE TABLE agent_settings (
  project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_key     text NOT NULL,
  model         text,
  temperature   real,
  enabled       boolean NOT NULL DEFAULT true,
  instructions  text,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, agent_key)
);
