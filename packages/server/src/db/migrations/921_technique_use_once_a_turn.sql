-- A technique counts once per turn: the unique index turns a second use in the same turn into a no-op.
-- Rows from before this migration keep turn_number NULL, and NULLs never conflict in a unique index.
ALTER TABLE technique_usage ADD COLUMN turn_number INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_technique_usage_turn ON technique_usage(technique_id, agent_id, turn_number);
