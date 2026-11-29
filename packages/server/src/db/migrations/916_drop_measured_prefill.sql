-- The measured prefill reading goes: nothing reads or writes it, and the engine plans only by a declared speed.
-- The index served only the reading's rescan. A body without the columns records this file as run.
-- REQUIRES-COLUMN: providers.measured_prefill_tokens_per_sec

DROP INDEX IF EXISTS idx_cost_records_prefill_sample;
ALTER TABLE providers DROP COLUMN measured_prefill_tokens_per_sec;
ALTER TABLE providers DROP COLUMN measured_prefill_at;
