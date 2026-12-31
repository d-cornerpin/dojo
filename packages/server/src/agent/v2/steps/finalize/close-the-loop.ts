// What a turn that did not serve the owner may leave them unaware of gets one engine-triggered follow-up turn:
// a finished one-shot task they asked for (completion report), and a contact's message nothing told them of.

import { v4 as uuidv4 } from 'uuid';
import type { ChannelKind } from '@dojo/shared';
import { createLogger } from '../../../../logger.js';
import { insertEngineEventIfAbsent } from '../../../../memory/message-store.js';
import { handInFieldExpr, taskScope, tsToMs } from '../../../../work/tracker-view.js';
import { peerOriginSql } from '../../../../work/peer-origin.js';
import { handedInSinceExpr, ownerEvidencedClose } from '../../../../work/done/record.js';
import { queueSelfWake } from '../../../shared-state.js';
import { getOwnerName, isPrimaryAgent } from '../../../../config/platform.js';
import { resolveRecipientDisplay } from '../../../../contacts/resolve-recipient.js';
import { unpromptedSendsToOwner } from '../../../../services/owner-now.js';
import { personWords } from '../../../../tracker/owner-words.js';
import { requestsTakenUpBy } from '../../../../work/task-turns.js';
import { turnParkedTheJob } from '../../engine-exit.js';
import { turnDeliveredToPerson, turnReachedPerson } from '../../answered-edge.js';
import { wordsSentTo } from '../../deliveries.js';
import { deliveryLabel } from '../../turn-address.js';
import type { FinalizeContext } from './index.js';

const logger = createLogger('v2-loop');

/** Schedules the owner-facing completion report. Never touches the turn state. */
export async function scheduleCompletionReport(ctx: FinalizeContext): Promise<void> {
  const { agentId, turnNumber, db, isA2ATurn, turnStartedAt } = ctx;

  // A2A only (a user turn already reports); the engine-triggered report turn cannot re-trigger; work
  // handed in since turn start, so reported once; one-shot only; a peer row only as its own card from a person; unreported.
  if (isA2ATurn) {
    try {
      const justCompleted = (db.prepare(`
        SELECT w.id AS id, w.title AS title, ${handInFieldExpr('w', 'note')} AS result, ${handInFieldExpr('w', 'outcome')} AS outcome FROM work w
        WHERE ${taskScope('w')} AND w.agent_id = ?
          AND ${handedInSinceExpr('w')}
          AND w.state NOT IN ('sent_back', 'abandoned')
          AND w.repeat_interval IS NULL AND NOT (${peerOriginSql('w')} AND NOT (w.requester_id IS ?
            AND EXISTS (SELECT 1 FROM messages s WHERE s.id = w.source_message_id AND s.a2a_thread_id IS NULL)))
        ORDER BY w.updated_at ASC
      `).all(agentId, tsToMs(turnStartedAt) ?? 0, agentId) as Array<{ id: string; title: string; result: string | null; outcome: string | null }>)
        .filter((t) => !ownerEvidencedClose(t.id));
      if (justCompleted.length > 0) {
        const notDone = justCompleted.some(t => t.outcome === 'cant_be_done');
        const taskLines = justCompleted
          .map(t => `  - "${t.title}"${t.outcome === 'cant_be_done' ? " (NOT done: handed in as can't be done)" : ''}${t.result ? `, ${t.result.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`)
          .join('\n');
        const reportMsg = (
          `[Engine event: completion report owed] You just ${notDone ? 'handed in' : 'finished'} work the owner asked for while you were talking to another agent, so they have not seen the result yet:\n` +
          `${taskLines}\n\n` +
          `Write the owner ONE short completion note as your reply (the engine delivers it to the owner): that the task(s) named ABOVE are done${notDone ? ', except those marked NOT done, which you say could not be done and why' : ''}, plus a one-line note of what you did. Hard limits:\n` +
          `- Mention ONLY the task(s) listed above. Do NOT list, summarize, or mention ANY other tasks, blockers, projects, or your overall status, this is a completion note, not a status report or a "what needs you" rundown.\n` +
          `- One or two sentences. Do NOT redo the work or re-run tools.\n` +
          `If there is genuinely nothing worth telling them, reply with [no-reply].`
        );
        const reportId = uuidv4();
        // An engine event (never shown to a human), picked up by the report turn the self-wake starts.
        insertEngineEventIfAbsent({
          work: null,
          id: reportId,
          agentId,
          content: reportMsg,
          sourceAgentId: null,
          originIntent: 'completion_report',
          turnNumber,
        });
        queueSelfWake(agentId, 'completion-report');
        logger.info('v2 close-the-loop: scheduled completion report after A2A turn', {
          agentId, taskCount: justCompleted.length, taskIds: justCompleted.map(t => t.id.slice(0, 8)),
        }, agentId);
      }
    } catch (err) {
      logger.warn('v2 close-the-loop completion-report scheduling failed (non-fatal)', {
        agentId, error: err instanceof Error ? err.message : String(err),
      }, agentId);
    }
  }
}

const ownerShouldKnow = (owner: string, person: string, channel: string, words: string): string =>
  `[Engine event: does ${owner} need to know?] ${person} wrote to you by ${channel}: ${words} You have answered ${person}. ${owner} does not see that conversation, and nothing has told ${owner} of this message. If ${owner} would want to know of it now or has to act on it, tell ${owner} now, by a door listed under [${owner} now] that reaches them now. Do not write to ${person} again. What you write in this turn appears on ${owner}'s dashboard: if ${owner} need not hear of it now, write only [no-reply].`;

/** A contact was answered and nothing told the owner: asks the agent once, after the reply, whether they need to know. */
export function askWhetherOwnerShouldKnow(ctx: FinalizeContext): void {
  const { agentId, turnNumber, turnCtx: { address: to, root }, db, counterparty } = ctx;
  if (!isPrimaryAgent(agentId) || !to?.routed || to.isOwner || to.deliveryChannel === 'phone'
    || counterparty.senderIsAgent || turnParkedTheJob(agentId) || ctx.turnCtx.commandOut) return;
  try {
    // Asked only when something of this turn reached the person (a file has no words), or words are on their way.
    const conversationId = root?.conversationId ?? null;
    if (conversationId === null || (!wordsSentTo(agentId, turnNumber, conversationId).length
      && !turnDeliveredToPerson(agentId, turnNumber, conversationId)
      && !turnReachedPerson(agentId, turnNumber, to.senderId))) return;
    const taken = requestsTakenUpBy(agentId, turnNumber);
    const request = db.prepare('SELECT m.content, m.channel, m.inbound_meta, m.created_at FROM work w JOIN messages m ON m.id = w.root_id WHERE w.id = ?');
    const rows = taken.map((id) => request.get(id) as (Parameters<typeof personWords>[0] & { created_at: number }) | undefined)
      .flatMap((row) => (row ? [row] : []));
    const words = rows.map((row) => `"${personWords(row).trim().slice(0, 600)}"`).join(' and ');
    if (!words) return;
    // Once for a request: not when any turn that took it up told the owner, or already asked. The ledger keeps whole seconds.
    const since = Math.min(...rows.map((row) => row.created_at)) - 1000;
    const sameRequest = (turn: number | null): boolean => turn !== null && requestsTakenUpBy(agentId, turn).some((id) => taken.includes(id));
    const asked = db.prepare("SELECT turn_number AS turnNumber FROM messages WHERE agent_id = ? AND origin_intent = 'owner_should_know' AND created_at >= ?")
      .all(agentId, since) as Array<{ turnNumber: number | null }>;
    if (asked.some((q) => sameRequest(q.turnNumber))
      || unpromptedSendsToOwner(since).some((s) => s.outcome === 'delivered' && sameRequest(s.turnNumber))) return;
    const person = resolveRecipientDisplay(to.deliveryChannel as ChannelKind, to.senderId) || to.name;
    const content = ownerShouldKnow(getOwnerName(), person, deliveryLabel(to.deliveryChannel), words);
    insertEngineEventIfAbsent({ work: null, id: `owner-should-know-${agentId}-${turnNumber}`, agentId, content, sourceAgentId: null, originIntent: 'owner_should_know', turnNumber });
    queueSelfWake(agentId, 'owner-should-know');
  } catch (err) {
    logger.warn('the question whether the owner should know was not written (non-fatal)', {
      agentId, turnNumber, error: err instanceof Error ? err.message : String(err),
    }, agentId);
  }
}
