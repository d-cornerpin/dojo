-- A live agent with no charter takes it from its earliest own system row that no turn and no engine line wrote.
-- After this step the charter column is the only place a helper's identity is read from. The Dreamer is skipped:
-- its identity is a file.
UPDATE agents SET charter = (
  SELECT TRIM(m.content) FROM messages m
   WHERE m.agent_id = agents.id AND m.role = 'system' AND m.turn_number IS NULL
     AND m.content NOT LIKE '[SOURCE:%' AND m.content NOT LIKE '[System%' AND m.content NOT LIKE '──%'
     AND m.content NOT LIKE '[working-note]%' AND m.content NOT LIKE '[working-note:internal]%'
     AND m.content NOT LIKE '[Agent ended turn without replying%'
   ORDER BY m.rowid LIMIT 1)
 WHERE charter IS NULL AND status <> 'terminated'
   AND id <> COALESCE((SELECT value FROM config WHERE key = 'dreamer_agent_id'), 'dreamer');
