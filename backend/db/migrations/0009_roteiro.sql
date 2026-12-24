-- 0009 — Estrutura e roteiro: arco do livro, capítulos, cenas com roteiro completo, estado dos personagens por capítulo,
-- segredos (quem sabe o quê e quando o leitor descobre), promessas e pagamentos, e as tarefas do Arquiteto e do Diretor de elenco.

CREATE TABLE outline_arcs (
  project_id  uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  structure   text,
  beats       jsonb NOT NULL DEFAULT '[]',     -- [{chave, nome, pct, resumo, capitulo}]
  status      text NOT NULL DEFAULT 'proposta' CHECK (status IN ('proposta', 'decidido')),
  notes       text NOT NULL DEFAULT '',
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE outline_chapters (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number        integer NOT NULL,
  title         text NOT NULL DEFAULT '',
  pov           text NOT NULL DEFAULT '',
  summary       text NOT NULL DEFAULT '',
  change_end    text NOT NULL DEFAULT '',     -- o que muda no fim do capítulo
  beat          text NOT NULL DEFAULT '',     -- momento da estrutura
  story_date    text NOT NULL DEFAULT '',     -- quando, na história
  target_words  integer,
  status        text NOT NULL DEFAULT 'proposta' CHECK (status IN ('proposta', 'decidido')),
  notes         text NOT NULL DEFAULT '',     -- ajustes marcados (ex.: personagem novo)
  node_id       uuid REFERENCES manuscript_nodes(id) ON DELETE SET NULL,   -- capítulo escrito no Manuscrito
  job_id        uuid REFERENCES chapter_jobs(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outline_chapters_by_project ON outline_chapters (project_id, number);

CREATE TABLE outline_scenes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chapter_id  uuid NOT NULL REFERENCES outline_chapters(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number      integer NOT NULL,
  title       text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'proposta' CHECK (status IN ('proposta', 'decidido')),
  brief       jsonb NOT NULL DEFAULT '{}',     -- o roteiro completo da cena
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outline_scenes_by_chapter ON outline_scenes (chapter_id, number);

-- estado de cada personagem no FIM de cada capítulo (0 = início do livro)
CREATE TABLE char_states (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name            text NOT NULL,
  chapter_number  integer NOT NULL,
  location        text NOT NULL DEFAULT '',
  physical        text NOT NULL DEFAULT '',
  emotional       text NOT NULL DEFAULT '',
  power           text NOT NULL DEFAULT '',
  items           text NOT NULL DEFAULT '',
  knows           text NOT NULL DEFAULT '',
  source          text NOT NULL DEFAULT 'roteiro',   -- roteiro (planejado) | arquivista (do texto aprovado) | autor
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX char_states_unique ON char_states (project_id, lower(name), chapter_number);

CREATE TABLE story_secrets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title          text NOT NULL,
  truth          text NOT NULL DEFAULT '',
  known_by       jsonb NOT NULL DEFAULT '[]',   -- [{nome, desde}] desde = capítulo (0 = desde o início)
  reader_learns  integer,                       -- capítulo em que o leitor descobre
  status         text NOT NULL DEFAULT 'oculto' CHECK (status IN ('oculto', 'revelado')),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE story_promises (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title            text NOT NULL,
  kind             text NOT NULL DEFAULT 'pista',     -- pista | misterio | promessa | objeto
  planted_chapter  integer,
  payoff_chapter   integer,
  status           text NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta', 'paga', 'abandonada')),
  notes            text NOT NULL DEFAULT '',
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE outline_jobs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  kind        text NOT NULL,                     -- arco | capitulos | cenas | elenco
  status      text NOT NULL DEFAULT 'running',   -- running | done | failed
  input       jsonb NOT NULL DEFAULT '{}',
  result      jsonb,
  cost_usd    numeric(12, 6) NOT NULL DEFAULT 0,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outline_jobs_by_project ON outline_jobs (project_id, created_at DESC);
