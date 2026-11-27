-- Notes still held by an ended helper (an older version did not pass them on at its end) go where an ending helper's
-- notes go now: the nearest living agent in its line of makers, else the main agent. Agents nobody made are left alone.
WITH RECURSIVE line(helper, at, hops) AS (
  SELECT id, parent_agent, 1 FROM agents
   WHERE status = 'terminated' AND parent_agent IS NOT NULL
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

-- A DeepSeek model saved with the old everyday reply cap gets today's; a cap the owner changed is left alone.
UPDATE models SET max_output_tokens = 32000, updated_at = datetime('now')
 WHERE api_model_id IN ('deepseek-v4-flash', 'deepseek-v4-pro') AND max_output_tokens = 384000
   AND provider_id IN (SELECT id FROM providers WHERE base_url LIKE '%deepseek.com%');
