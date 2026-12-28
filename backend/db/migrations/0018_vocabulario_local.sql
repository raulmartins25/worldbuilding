-- 0018 — Fala local nos lugares: palavras, saudações, xingamentos, medidas e nomes de coisas próprios de cada região.
ALTER TABLE place_senses ADD COLUMN IF NOT EXISTS vocabulario text NOT NULL DEFAULT '';
