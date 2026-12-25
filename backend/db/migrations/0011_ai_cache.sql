-- 0011 — uso detalhado das chamadas de IA: tokens lidos do cache, gravados no cache e de raciocínio
ALTER TABLE ai_runs ADD COLUMN IF NOT EXISTS cached_tokens integer;
ALTER TABLE ai_runs ADD COLUMN IF NOT EXISTS cache_write_tokens integer;
ALTER TABLE ai_runs ADD COLUMN IF NOT EXISTS reasoning_tokens integer;
