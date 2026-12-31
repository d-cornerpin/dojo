// The one way a service agent is woken with a report: the Dojo's own note on the events lane, which the turn it
// drives reads whole. A work order also shows in the agent's chat.

import { v4 as uuidv4 } from 'uuid';
import { broadcast } from '../gateway/ws.js';
import { insertEngineEventIfAbsent } from '../memory/message-store.js';
import { WORK_ORDER_INTENTS } from '../memory/store.js';
import { getAgentRuntime } from './runtime.js';
import type { RunOutcome } from './shared-state.js';

export function wakeWithReport(agentId: string, report: string, intent: 'pm_review' | 'healing_cycle' | 'dream_cycle'): Promise<RunOutcome> {
  const id = uuidv4();
  const note = insertEngineEventIfAbsent({ id, agentId, content: report, sourceAgentId: null, originIntent: intent, work: null });
  if (note && WORK_ORDER_INTENTS.has(intent)) {
    broadcast({ type: 'chat:message', agentId, message: { id, agentId, role: 'user', content: report, tokenCount: null, modelId: null, cost: null, latencyMs: null, createdAt: note.createdAt } });
  }
  return getAgentRuntime().handleMessage(agentId, report);
}
