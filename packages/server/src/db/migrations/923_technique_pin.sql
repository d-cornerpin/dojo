-- Every technique starts unpinned; a pinned one changes only when the owner asks.
ALTER TABLE techniques ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
