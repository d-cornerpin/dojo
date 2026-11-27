-- Notes still held by an ended helper (an older version did not pass them on at its end) go where an ending helper's
-- notes go now: the nearest living agent in its line of makers, else the main agent. Agents nobody made, and persistent
-- ones (sensei, agent_type 'persistent', persist=true: the test completeAgent applies), are left alone.
WITH RECURSIVE line(helper, at, hops) AS (
  SELECT id, parent_agent, 1 FROM agents
   WHERE status = 'terminated' AND parent_agent IS NOT NULL
     AND classification IS NOT 'sensei' AND agent_type IS NOT 'persistent'
     AND (CASE WHEN json_valid(config) THEN json_extract(config, '$.persist') END) IS NOT 1
  UNION ALL
  SELECT l.helper, a.parent_agent, l.hops + 1 FROM line l JOIN agents a ON a.id = l.at
   WHERE a.status = 'terminated' AND a.parent_agent IS NOT NULL AND l.hops < 16
), heir(helper, agent) AS (
  SELECT l.helper, COALESCE(
      (SELECT x.at FROM line x JOIN agents a ON a.id = x.at
        WHERE x.helper = l.helper AND a.status <> 'terminated' ORDER BY x.hops LIMIT 1),
      (SELECT value FROM config WHERE key = 'primary_agent_id'))
    FROM line l WHERE l.hops = 1
)
UPDATE vault_entries SET agent_id = (SELECT agent FROM heir WHERE heir.helper = vault_entries.agent_id), updated_at = datetime('now')
 WHERE agent_id IN (SELECT helper FROM heir WHERE agent IS NOT NULL AND agent <> helper);
