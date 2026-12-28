-- 0016 — Sentidos dos lugares e mecânica das regras do mundo.
-- place_senses: o que se vê, ouve, cheira e toca em cada lugar ou região; como a luz muda; perigos; o detalhe que só ele tem.
-- rule_mechanics: para magia, itens, espécies, criaturas, divindades, religiões e saberes: o que faz, o custo, o limite,
-- as exceções, como aparece na prosa, quem pode usar, o que acontece se abusar e o que ela NUNCA permite.
CREATE TABLE IF NOT EXISTS place_senses (
  entry_id    uuid PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  visao       text NOT NULL DEFAULT '',
  sons        text NOT NULL DEFAULT '',
  cheiros     text NOT NULL DEFAULT '',
  texturas    text NOT NULL DEFAULT '',
  gostos      text NOT NULL DEFAULT '',
  luz         text NOT NULL DEFAULT '',
  vida        text NOT NULL DEFAULT '',
  perigos     text NOT NULL DEFAULT '',
  detalhe     text NOT NULL DEFAULT '',
  evitar      text NOT NULL DEFAULT '',
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS place_senses_by_project ON place_senses (project_id);

CREATE TABLE IF NOT EXISTS rule_mechanics (
  entry_id     uuid PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  efeito       text NOT NULL DEFAULT '',
  custo        text NOT NULL DEFAULT '',
  limite       text NOT NULL DEFAULT '',
  excecoes     text NOT NULL DEFAULT '',
  sinais       text NOT NULL DEFAULT '',
  quem_pode    text NOT NULL DEFAULT '',
  consequencia text NOT NULL DEFAULT '',
  nunca        text NOT NULL DEFAULT '',
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rule_mechanics_by_project ON rule_mechanics (project_id);
