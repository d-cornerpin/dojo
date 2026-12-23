import { getDb } from '../db/connection.js';
import { getPrimaryAgentId, isPrimaryAgent } from '../config/platform.js';
import { postAgentNotice } from '../agent/agent-notice.js';
import { createLogger } from '../logger.js';
import { taskScope, STATE_TO_STATUS_SQL } from '../work/tracker-view.js';
import { workingExpr } from '../work/terminal-states.js';
import { healerRepairs } from './healer-mode.js';

const logger = createLogger('runtime');

// When a sub-agent enters 'error'/'paused', make the primary AWARE via postAgentNotice, the
// awareness lane (role='user'): a role='system' row is stripped by the model-message builder,
// so it could not reach the model at all. The model may act or surface it, never forced to reply.
// Called only after the auto-wake grace period: errors that self-resolve never alert the primary.
export async function notifyPrimaryOfInjury(
  injuredAgentId: string,
  errorMessage: string,
  pausedByLoop: boolean,
): Promise<void> {
  // The user sees the primary's own error banner; never notify the primary about itself.
  if (isPrimaryAgent(injuredAgentId)) return;

  const primaryId = getPrimaryAgentId();
  if (!primaryId || primaryId === injuredAgentId) return;

  try {
    const db = getDb();
    const injured = db.prepare('SELECT name, classification FROM agents WHERE id = ?').get(injuredAgentId) as
      | { name: string; classification: string }
      | undefined;
    if (!injured) return;

    interface StalledTaskRow { id: string; title: string; status: string }
    const stalledTasks = db.prepare(`
      SELECT w.id AS id, w.title AS title, ${STATE_TO_STATUS_SQL('w.state')} AS status FROM work w
      WHERE ${taskScope('w')} AND w.agent_id = ? AND ${workingExpr('w', true)}
      ORDER BY w.updated_at DESC
      LIMIT 5
    `).all(injuredAgentId) as StalledTaskRow[];

    const stateLabel = pausedByLoop ? 'paused (hit an error loop)' : 'injured';
    const firstLineOfError = errorMessage.split('\n')[0].slice(0, 80);
    const errorHint = firstLineOfError ? ` ("${firstLineOfError}")` : '';
    const stalledNote = stalledTasks.length > 0
      ? ` ${stalledTasks.length} of its task${stalledTasks.length === 1 ? '' : 's'} stalled.`
      : '';

    // Brief, self-attributed, never the firehose: full error, task list and options stay on the Healer.
    postAgentNotice({
      toAgentId: primaryId,
      fromName: 'Healer',
      brief: `${injured.name} got ${stateLabel}${errorHint} and auto-recovery couldn't unstick it.${stalledNote} Want me to reset it or hand its work to another agent?${healerRepairs() ? " I'm also on it in parallel." : ''}`,
      intent: 'agent_health',
    });

    logger.info('Primary agent notified of sub-agent injury', {
      injuredAgentId,
      injuredName: injured.name,
      stalledTaskCount: stalledTasks.length,
    }, primaryId);
  } catch (err) {
    logger.warn('Failed to notify primary of injury', {
      injuredAgentId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
