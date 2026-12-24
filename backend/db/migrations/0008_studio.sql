-- 0008 — Criação com o Condutor (substitui a Fundação): conversa, bíblia com status e registro de decisões.
-- A Fundação só tinha dados de teste; as tabelas dela saem.

DROP TABLE IF EXISTS foundation_answers;
DROP TABLE IF EXISTS foundations;

CREATE TABLE studios (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  user_id           uuid REFERENCES users(id) ON DELETE SET NULL,
  phase             text NOT NULL DEFAULT 'intencao',
  phases_done       text[] NOT NULL DEFAULT '{}',
  mode              text NOT NULL DEFAULT 'entrevista',      -- entrevista | proposta
  summary           text NOT NULL DEFAULT '',                -- resumo das mensagens antigas
  summarized_until  timestamptz,
  busy_since        timestamptz,                             -- turno do Condutor em andamento
  data              jsonb NOT NULL DEFAULT '{}',             -- {materialize:{fase:{status,...}}}
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE studio_messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  studio_id   uuid NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('user', 'assistant', 'note')),
  content     text NOT NULL DEFAULT '',
  card        jsonb,                                         -- pergunta, amostras, nomes, conflitos, resumo de fase, registros
  meta        jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX studio_messages_by_studio ON studio_messages (studio_id, created_at);

CREATE TABLE bible_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id         uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key                text NOT NULL,
  section            text NOT NULL,
  title              text NOT NULL,
  body               text NOT NULL DEFAULT '',
  status             text NOT NULL CHECK (status IN ('decidido', 'proposta', 'aberto', 'alterado', 'arquivado')),
  priority           smallint,                                -- pendências: 1 trava já … 3 pode esperar
  blocks             text,                                    -- pendências: o que fica travado
  phase              text,
  decided_by         text,                                    -- autor | ia
  supersedes         uuid REFERENCES bible_items(id) ON DELETE SET NULL,
  source_message_id  uuid REFERENCES studio_messages(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
-- uma versão viva por chave; as antigas ficam como alterado/arquivado para o histórico
CREATE UNIQUE INDEX bible_items_live_key ON bible_items (project_id, key) WHERE status IN ('decidido', 'proposta', 'aberto');
CREATE INDEX bible_items_by_project ON bible_items (project_id, section);

CREATE TABLE bible_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_id     uuid REFERENCES bible_items(id) ON DELETE SET NULL,
  key         text NOT NULL,
  action      text NOT NULL,                                 -- decidido | proposto | aberto | alterado | arquivado | aprovado | recusado | desfeito | editado
  before      text,
  after       text,
  actor       text NOT NULL,                                 -- autor | condutor
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bible_log_by_project ON bible_log (project_id, created_at);
