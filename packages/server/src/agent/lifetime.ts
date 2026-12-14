import { getDb } from '../db/connection.js';

/** What really happened over an agent's whole life, read from its own history: answered turns,
 *  finished tasks and scheduled runs. A task or run counts for whoever closed it (assignee first). */
export function agentLifetime(agentId: string): { answered: number; tasks: number; runs: number } {
  const db = getDb();
  const count = (sql: string): number => (db.prepare(sql).get(agentId) as { n: number }).n;
  return {
    answered: count('SELECT COUNT(*) AS n FROM turns WHERE agent_id = ? AND answered = 1'),
    tasks: count(`SELECT COUNT(*) AS n FROM work WHERE kind = 'task' AND state = 'done' AND COALESCE(assignee_agent, agent_id) = ?`),
    runs: count(`SELECT COUNT(*) AS n FROM work WHERE kind = 'occurrence' AND state = 'done' AND COALESCE(assignee_agent, agent_id) = ?`),
  };
}
