-- 924: the record of what the agent brought the owner unasked, and the old mail vectors dropped once.

-- Derived data: mail stored before this version was embedded with its notice framing, and the drain
-- re-embeds each mail by the words of the sender, so every dropped vector is re-made on the local model.
DELETE FROM embeddings WHERE source_type = 'message' AND source_id IN (SELECT id FROM messages WHERE channel = 'email');

-- What the agent told the owner unasked ('told', with its door and why) or what he said not to raise
-- ('never', with his words); `refs` is a JSON list of "msg:", "vault:", "work:" and "cal:" refs.
CREATE TABLE raises (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  refs TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL CHECK (state IN ('told','never')),
  channel TEXT,
  why TEXT,
  turn_number INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX ix_raises_agent ON raises(agent_id, state, created_at);

-- When a look last re-read this memory; NULL is never.
ALTER TABLE vault_entries ADD COLUMN looked_at TEXT;

-- A look reads new memories by creation order inside a bounded window, never sorting the whole vault.
CREATE INDEX IF NOT EXISTS idx_vault_agent_created ON vault_entries(agent_id, created_at);

CREATE TRIGGER IF NOT EXISTS raises_embed_ad AFTER DELETE ON raises BEGIN
  DELETE FROM embeddings WHERE source_type = 'raise' AND source_id = old.id;
END;
