-- 0015 — Forma do capítulo no roteiro: zoom (distância narrativa) e temperatura (1 calmaria … 5 clímax).
-- O tamanho já existia (target_words). Os campos novos da cena (hora, clima, sentidos, desfecho, valor, batidas com subtexto)
-- ficam no jsonb brief de outline_scenes e não precisam de coluna.
ALTER TABLE outline_chapters ADD COLUMN IF NOT EXISTS zoom text NOT NULL DEFAULT ''
  CHECK (zoom IN ('', 'panoramico', 'equilibrado', 'close'));
ALTER TABLE outline_chapters ADD COLUMN IF NOT EXISTS tension smallint CHECK (tension BETWEEN 1 AND 5);
