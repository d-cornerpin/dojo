// A helper refused twice for the same reason: its maker is told once. Lives apart from the shared tool
// helpers so they do not import the agent runtime.
import { getDb } from '../../db/connection.js';
import { isPrimaryAgent, isSystemServiceAgent } from '../../config/platform.js';
import { redactText } from '../../inspect/redact.js';
import { postAgentNotice } from '../agent-notice.js';
import { liveMakerOf } from '../spawner.js';
import { taskScope } from '../../work/tracker-view.js';
import { workingExpr } from '../../work/terminal-states.js';
import { auditActionOf } from './util.js';

/** A helper refused twice for the same stored reason: its maker hears once, on its next turn. */
export function noteRepeatedRefusal(agentId: string, tool: string, reason: string): void {
  if (isPrimaryAgent(agentId) || isSystemServiceAgent(agentId)) return;
  const detail = redactText(reason, [agentId]);
  // Only refusals since the helper opened its newest task it still holds count; a helper with no task keeps the all-time count.
  const seen = getDb().prepare(`SELECT COUNT(*) AS n, (SELECT name FROM agents WHERE id = ?) AS helper FROM audit_log WHERE agent_id = ? AND result = 'denied' AND detail = ? AND action_type = ? AND audit_log.created_at >= COALESCE((SELECT datetime(MAX(w.opened_at) / 1000, 'unixepoch') FROM work w WHERE ${taskScope('w')} AND COALESCE(w.assignee_agent, w.agent_id) = ? AND ${workingExpr('w', true)}), '1970-01-01')`)
    .get(agentId, agentId, detail, auditActionOf(tool), agentId) as { n: number; helper: string | null };
  if (seen.n === 2) postAgentNotice({ toAgentId: liveMakerOf(agentId), fromName: 'Dojo', selfIntro: false,
    brief: `Helper "${seen.helper ?? agentId}" (id ${agentId.slice(0, 8)}) was refused ${tool} twice for the same reason. What the engine told the helper (about the helper's own limits, not yours): ${detail.replace(/\.$/, '')}. If the helper needs this, the main agent can widen the helper's scope with update_agent; otherwise change the helper's plan.` });
}
