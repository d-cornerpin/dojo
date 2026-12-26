-- When the owner saw an agent's message (epoch ms); equal to created_at when it was before him as it came.
-- Everything said before this update counts as seen, so nothing old is new.
ALTER TABLE messages ADD COLUMN seen_at INTEGER;
UPDATE messages SET seen_at = created_at WHERE role = 'assistant';
-- The condition is `bubble` in services/activity.ts, word for word, or the index is not used.
CREATE INDEX ix_msg_said ON messages(seq, seen_at) WHERE role = 'assistant' AND lane = 'owner' AND retired_at IS NULL
  AND display_tier = 'user-visible' AND display_kind IN ('agent-text', 'fallback');
CREATE INDEX ix_turn_artifacts_turn ON turn_artifacts(agent_id, turn_number);
CREATE INDEX ix_work_result_delivery ON work(result_delivery_id) WHERE result_delivery_id IS NOT NULL;
