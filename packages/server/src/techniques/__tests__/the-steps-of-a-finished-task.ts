// The records a finished task leaves of how it was done: the turn that worked it and the calls of that turn.
import type Database from 'better-sqlite3';

export type Step = [tool: string, args?: Record<string, unknown>];
let turn = 1000;

export function tookSteps(db: Database.Database, taskId: string, agentId: string, steps: Step[] = [['file_read'], ['file_write']]): void {
  const at = Date.now();
  turn += 1;
  db.prepare("INSERT OR IGNORE INTO agents (id, name, status) VALUES (?, ?, 'idle')").run(agentId, agentId);
  db.prepare("INSERT INTO work_events (work_id, kind, payload, actor, created_at) VALUES (?, 'claim_turn', ?, ?, ?)")
    .run(taskId, JSON.stringify({ turn_number: turn, agent_id: agentId, how: 'claimed' }), agentId, at);
  steps.forEach(([name, input = {}], i) => db.prepare("INSERT INTO messages (id, agent_id, role, content, turn_number, created_at) VALUES (?, ?, 'assistant', ?, ?, ?)")
    .run(`${taskId}-call-${i}`, agentId, JSON.stringify([{ type: 'tool_use', id: `${taskId}-${i}`, name, input }]), turn, at));
}
