-- What the nightly pass sent the Trainer, one row per batch, under the thread it went on. `items` is the JSON list of
-- the finished tasks and lessons in it, each with its task id: where a draft made from it came from.
CREATE TABLE technique_learning_batches (
  thread_id TEXT PRIMARY KEY,
  items TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
-- The batch a technique was drafted from; NULL for every technique made before this column or by anyone else.
ALTER TABLE techniques ADD COLUMN learned_from TEXT;
-- A batch sent before the update and not yet served is still a learning batch.
INSERT OR IGNORE INTO technique_learning_batches (thread_id, items, created_at)
  SELECT a2a_thread_id, '[]', created_at FROM messages
   WHERE a2a_thread_id IS NOT NULL AND id = (SELECT json_extract(value, '$.messageId') FROM config WHERE key = 'trainer.nightly_batch' AND json_valid(value));
