// Records on the turn whether a person's message is work (the decision model's verdict, or an explicit tracker ask).
// The pause side at turn end reads it.

import { getDb } from '../../../../db/connection.js';
import { isDreamerAgent, isHealerAgent, isPMAgent } from '../../../../config/platform.js';
import type { TurnContext } from '../../../turn-context.js';
import { createLogger } from '../../../../logger.js';
import { inboundIsWork } from '../../classifiers/inbound-routing.js';
import { looksLikeEngineMessage, userExplicitlyAsksToCreateTracker } from '../../classifiers/multistep.js';

const logger = createLogger('v2-loop');

export interface WorkVerdictInput {
  readonly agentId: string;
  readonly loopCount: number;
  readonly turnCtx: TurnContext;
  /** The stored row, compared whole with a creation prompt. */
  readonly lastUserMessageContent: string | null;
  readonly personSaid: string;
}

export async function recordWorkVerdict(input: WorkVerdictInput): Promise<void> {
  const { agentId, loopCount, turnCtx, lastUserMessageContent, personSaid } = input;

  // Engine classifies rather than trusting prompt instructions: first loop with a real user message.
  // PM/Healer/Dreamer skip: their engine-synthetic rows are not user asks; the Healer has no tracker tools.
  if (loopCount === 1 && lastUserMessageContent && !isPMAgent(agentId) && !isHealerAgent(agentId) && !isDreamerAgent(agentId)) {
    try {
      const db = getDb();
      // Skip a creation prompt: it is byte-identical to a system row (the bootstrap twin).
      const bootstrapTwin = db.prepare(
        `SELECT 1 FROM messages WHERE agent_id = ? AND role = 'system' AND content = ? LIMIT 1`,
      ).get(agentId, lastUserMessageContent);
      if (!bootstrapTwin && !looksLikeEngineMessage(personSaid)) {
        const explicit = userExplicitlyAsksToCreateTracker(personSaid);
        const verdict = explicit || await inboundIsWork(turnCtx, agentId, personSaid);
        turnCtx.inboundClassifiedAsWork = verdict;
        logger.info('v2 inbound judged', { agentId, verdict, explicit }, agentId);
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
