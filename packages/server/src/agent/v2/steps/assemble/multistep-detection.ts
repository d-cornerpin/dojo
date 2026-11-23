// Engine-side judgment of whether a person's message is work. The verdict is recorded on the turn: the 30-second
// start-line timer reads it so chat never gets a start line.

import { getDb } from '../../../../db/connection.js';
import { isDreamerAgent, isHealerAgent, isPMAgent } from '../../../../config/platform.js';
import { type AgentTurnState } from '../../state.js';
import type { TurnContext } from '../../../turn-context.js';
import { createLogger } from '../../../../logger.js';
import { inboundIsWork } from '../../classifiers/inbound-routing.js';
import { looksLikeEngineMessage, userExplicitlyAsksToCreateTracker } from '../../classifiers/multistep.js';

const logger = createLogger('v2-loop');

export interface MultistepInput {
  readonly agentId: string;
  readonly turnCtx: TurnContext;
  readonly lastUserMessageContent: string | null;
}

export async function judgeInboundWork(state: AgentTurnState, input: MultistepInput): Promise<void> {
  const { agentId, turnCtx, lastUserMessageContent } = input;

  // Engine classifies rather than trusting prompt instructions: first loop with a real user message.
  // PM/Healer/Dreamer skip: their engine-synthetic rows are not user asks; the Healer has no tracker tools.
  if (state.loopCount === 1 && lastUserMessageContent && !isPMAgent(agentId) && !isHealerAgent(agentId) && !isDreamerAgent(agentId)) {
    try {
      const db = getDb();
      // Skip a creation prompt: it is byte-identical to a system row (the bootstrap twin).
      const bootstrapTwin = db.prepare(
        `SELECT 1 FROM messages WHERE agent_id = ? AND role = 'system' AND content = ? LIMIT 1`,
      ).get(agentId, lastUserMessageContent);
      if (!bootstrapTwin && !looksLikeEngineMessage(lastUserMessageContent)) {
        const explicit = userExplicitlyAsksToCreateTracker(lastUserMessageContent);
        const verdict = explicit || await inboundIsWork(turnCtx, agentId, lastUserMessageContent);
        const work = !explicit && verdict === true;
        turnCtx.inboundClassifiedAsWork = verdict;
        logger.info('v2 inbound judged', { agentId, work, explicit }, agentId);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/no such table/i.test(msg)) {
        logger.debug('v2 inbound judgment: tracker tables not present (expected in tests/fresh DBs)', { agentId }, agentId);
      } else {
        logger.warn('v2 inbound judgment failed (non-fatal)', { agentId, error: msg }, agentId);
      }
    }
  }
}
