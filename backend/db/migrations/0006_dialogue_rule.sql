-- 0006 — regra "Diálogos sem eco" ligada/desligada por mundo (ligada por padrão)
ALTER TABLE projects ADD COLUMN dialogue_rule boolean NOT NULL DEFAULT true;
