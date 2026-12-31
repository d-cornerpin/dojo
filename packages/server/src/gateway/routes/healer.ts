import { Hono } from 'hono';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../../db/connection.js';
import { createLogger } from '../../logger.js';
import { broadcast } from '../ws.js';
import { getHealerConfig, setHealerConfig, scheduleHealingCycle, runHealingCycle, sendHealerReport, HEALER_MODES } from '../../healer/healer-agent.js';
import { getPrimaryAgentId } from '../../config/platform.js';
import { getAgentRuntime } from '../../agent/runtime.js';
import { insertEngineEventIfAbsent } from '../../memory/message-store.js';
import { tellOwnerHealerAsks } from '../../healer/owner-notices.js';
import { toolResultOf } from '../../agent/tool-outcome.js';
import { routeFailure } from './route-failure.js';
import { refuseAgentModel } from '../../agent/main-model-floor.js';
import { setAgentModel } from '../../agent/model-switch.js';
import { refuseBadClockTime } from '../../config/clock-time.js';
import { ownModel } from '../../memory/writer.js';

const logger = createLogger('healer-routes');

export const healerRouter = new Hono();

// GET /config (get healer settings)
healerRouter.get('/config', (c) => {
  const config = getHealerConfig();
  return c.json({ ok: true, data: config });
});

// POST /config (update healer settings)
healerRouter.post('/config', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body) return c.json({ ok: false, error: 'Invalid request body' }, 400);

  // Refuse before any write: memory fit first, then the 64K main-model floor, so the refusal names the true reason.
  const { getHealerAgentId } = await import('../../config/platform.js');
  const newModel = typeof body.modelId === 'string' ? body.modelId : null;
  const current = ownModel(getHealerAgentId());
  const refused = await refuseAgentModel(newModel, current);
  if (refused) return c.json({ ok: false, error: refused }, 400);

  const badTime = body.healerTime === undefined ? null : refuseBadClockTime(body.healerTime);
  if (badTime) return c.json({ ok: false, error: badTime }, 400);

  // The nightly healing run reads the mode back by exact word, so refuse any other value (a
  // stray word or a non-text one) here, before any write, instead of storing one it reads as neither.
  if (body.healerMode !== undefined && !HEALER_MODES.includes(body.healerMode)) {
    return c.json({ ok: false, error: `Healer mode must be one of: ${HEALER_MODES.join(', ')}.` }, 400);
  }
  if (body.modelId !== undefined && typeof body.modelId !== 'string') {
    return c.json({ ok: false, error: 'Model id must be text.' }, 400);
  }

  setHealerConfig({
    modelId: body.modelId,
    healerTime: body.healerTime,
    healerMode: body.healerMode,
  });

  if (body.modelId) await setAgentModel(getHealerAgentId(), body.modelId);

  // Reschedule with new config
  scheduleHealingCycle();

  return c.json({ ok: true, data: getHealerConfig() });
});

// GET /proposals (pending ones always, resolved ones only from the last 48h; older rows stay in the DB)
healerRouter.get('/proposals', (c) => {
  const db = getDb();
  const proposals = db.prepare(`
    SELECT * FROM healer_proposals
    WHERE status = 'pending'
       OR datetime(COALESCE(resolved_at, created_at)) >= datetime('now', '-48 hours')
    ORDER BY
      CASE status WHEN 'pending' THEN 0 ELSE 1 END,
      created_at DESC
    LIMIT 50
  `).all();
  return c.json({ ok: true, data: proposals });
});

// POST /proposals/:id (approve or deny a proposal)
healerRouter.post('/proposals/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  if (!body || !body.action) return c.json({ ok: false, error: 'action is required' }, 400);

  const result = resolveHealerProposal({
    id,
    action: body.action,
    note: (body.note as string | undefined) ?? null,
  });
  if (!result.ok) {
    return c.json({ ok: false, error: result.error }, result.code === 'not_found' ? 404 : 400);
  }
  return c.json({ ok: true, data: { status: result.status } });
});

// GET /actions (auto-fix actions from the last 48 hours; older rows stay in the DB)
healerRouter.get('/actions', (c) => {
  const db = getDb();
  const actions = db.prepare(`
    SELECT * FROM healer_actions
    WHERE datetime(created_at) >= datetime('now', '-48 hours')
    ORDER BY created_at DESC
    LIMIT 50
  `).all();
  return c.json({ ok: true, data: actions });
});

// GET /diagnostics (latest diagnostic report)
healerRouter.get('/diagnostics', (c) => {
  const db = getDb();
  const latest = db.prepare('SELECT * FROM healer_diagnostics ORDER BY created_at DESC LIMIT 1').get();
  return c.json({ ok: true, data: latest ?? null });
});

// POST /run (trigger an immediate healing cycle, for testing)
healerRouter.post('/run', async (c) => {
  try {
    const result = await runHealingCycle();
    return c.json({ ok: true, data: result });
  } catch (err) {
    return routeFailure(c, logger, err, { message: 'The health check could not be run. Try again.' });
  }
});

// POST /report/send (email the healer report and archive the log)
healerRouter.post('/report/send', async (c) => {
  try {
    const result = await sendHealerReport();
    if (!result.ok) {
      const status = (result.error === 'NO_EMAIL_CONFIGURED' || result.error === 'NO_OWNER_MAILBOX') ? 400 : 500;
      return c.json({ ok: false, error: result.error }, status);
    }
    return c.json({ ok: true, data: { message: 'Report sent and archived' } });
  } catch (err) {
    return routeFailure(c, logger, err, { message: 'The report could not be sent. Check the email set up in Settings, then try again.' });
  }
});

// The owner's yes runs the held call itself, once: no re-wake, so a restart or a busy Healer brings no second card.
// A failed run never reads as done: the card says failed and the Healer is woken to act on it or tell the main agent.
async function runApprovedCall(id: string, agentId: string, signature: string, argsJson: string): Promise<void> {
  let summary: string;
  let failed = true;
  try {
    const { executeTool } = await import('../../agent/tools/index.js');
    const r = toolResultOf(await executeTool(agentId, { id: uuidv4(), name: signature.slice(0, signature.indexOf(':')), arguments: JSON.parse(argsJson) }));
    [summary, failed] = [r.content.slice(0, 500), r.isError];
  } catch (err) {
    summary = `It could not be run: ${err instanceof Error ? err.message : String(err)}`;
  }
  getDb().prepare(`UPDATE healer_proposals SET ${failed ? "status = 'failed'" : "applied_at = datetime('now')"}, result_summary = ? WHERE id = ?`).run(summary, id);
  try { broadcast({ type: 'healer:proposal', data: failed ? { id } : { id, status: 'applied' } }); } catch { /* best effort */ }   // the card reloads its row
  const { deliverA2ANotice } = await import('../../agent/a2a-notice.js');
  await deliverA2ANotice({
    intent: failed ? 'QUESTION' : 'FYI', threadId: `approved-${id}`, requiresResponse: failed, toAgent: agentId, fromAgent: 'system',
    payload: `The owner approved your held change [ID: ${id.slice(0, 8)}] and the Dojo ran it${failed ? '; it failed, so act on it or tell the main agent' : ''}. Result: ${summary}`,
  }, 'Approved-change notice to the Healer', { proposalId: id });
}

// Shared proposal-resolution core: the dashboard route (POST /proposals/:id) and the iMessage
// approve/deny lane (services/imessage-commands.ts) both resolve through this one function so the
// two surfaces cannot drift. The caller establishes owner authority; this core does no auth.

export type ResolveHealerProposalResult =
  | { ok: true; status: 'approved' | 'denied'; title: string }
  | { ok: false; code: 'not_found' | 'already_resolved' | 'bad_action'; error: string };

export function resolveHealerProposal(input: {
  id: string;
  action: string;
  note?: string | null;
}): ResolveHealerProposalResult {
  const { id } = input;
  const note = input.note ?? null;
  const db = getDb();
  const proposal = db.prepare('SELECT * FROM healer_proposals WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!proposal) return { ok: false, code: 'not_found', error: 'Proposal not found' };
  if (proposal.status !== 'pending') return { ok: false, code: 'already_resolved', error: `Proposal is already ${proposal.status}` };

  const title = String(proposal.title ?? 'a sensitive change');

  if (input.action === 'approve') {
    db.prepare("UPDATE healer_proposals SET status = 'approved', resolved_at = datetime('now') WHERE id = ?").run(id);
    logger.info('Healer proposal approved', { proposalId: id, title: proposal.title });
    // Status-stamped broadcast so a pending decision toast drops even when the owner approved from
    // another surface (the Vitals card or an iMessage reply).
    try { broadcast({ type: 'healer:proposal', data: { id, status: 'approved' } }); } catch { /* best effort */ }
    tellOwnerHealerAsks(false);   // a decision re-counts the queue; the last one ends the card

    const signature = proposal.approval_signature as string | null;
    const argsJson = proposal.approval_args_json as string | null;
    if (signature && argsJson && proposal.agent_id) {
      runApprovedCall(id, proposal.agent_id as string, signature, argsJson).catch((err) => {
        logger.warn('Approved held call did not finish', { proposalId: id, error: err instanceof Error ? err.message : String(err) });
      });
    } else {
      // A fix written in words: wake a healing cycle after ~30s (lets the status write settle) so it applies soon.
      setTimeout(() => {
        runHealingCycle().catch((err) => {
          logger.warn('Post-approval healing cycle kick failed', {
            proposalId: id, error: err instanceof Error ? err.message : String(err),
          });
        });
      }, 30_000);
    }

    return { ok: true, status: 'approved', title };
  }

  // Verb mapping: the owner card says "decline", this route's verb is `deny`, and the stored
  // `healer_proposals.status` is 'denied'. All three mean the same thing.
  if (input.action === 'deny') {
    db.prepare("UPDATE healer_proposals SET status = 'denied', user_note = ?, resolved_at = datetime('now') WHERE id = ?").run(note ?? null, id);
    // Same status-stamped broadcast as the approve branch.
    try { broadcast({ type: 'healer:proposal', data: { id, status: 'denied' } }); } catch { /* best effort */ }
    tellOwnerHealerAsks(false);   // a decision re-counts the queue; the last one ends the card

    // Send denial + user note to primary agent for discussion
    try {
      const primaryId = getPrimaryAgentId();
      const msgId = uuidv4();
      const content = [
        '[SOURCE: HEALER PROPOSAL DENIED: the user denied a proposed fix and may want to discuss alternatives]',
        '',
        `Denied proposal: ${proposal.title}`,
        `Reason from Healer: ${proposal.description}`,
        `Proposed fix: ${proposal.proposed_fix}`,
        note ? `User's note: "${note}"` : 'User did not provide a note.',
        '',
        'Please discuss this with the user and figure out the right solution.',
        'If you resolve it, save the outcome to the vault so the Healer learns for next time.',
      ].join('\n');

      // A Healer-denied discussion prompt is engine traffic: it goes on the events lane (conv_key NULL),
      // not into the primary's chat rows, and surfaces as a pending engine event.
      insertEngineEventIfAbsent({
        work: null,
        id: msgId,
        agentId: primaryId,
        content,
        sourceAgentId: null,
        originIntent: 'healer',
      });

      // The row is on the events lane, so its live broadcast rides interagent:message, never
      // chat:message (a chat frame would show a bubble that vanishes on reload).
      broadcast({
        type: 'interagent:message',
        agentId: primaryId,
        message: {
          id: msgId,
          agentId: primaryId,
          role: 'user',
          content,
          createdAt: new Date().toISOString(),
          sourceAgentId: null,
          senderName: 'Healer',
          recipientName: null,
          threadId: null,
          intent: 'healer',
          requiresResponse: false,
          originKind: 'engine',
        },
      });

      // Trigger primary agent to process the denied proposal
      const runtime = getAgentRuntime();
      runtime.handleMessage(primaryId, content).catch(err => {
        logger.error('Failed to notify primary agent of denied proposal', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    } catch (err) {
      logger.error('Failed to send denial to primary agent', {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    logger.info('Healer proposal denied', { proposalId: id, title: proposal.title, note });
    return { ok: true, status: 'denied', title };
  }

  return { ok: false, code: 'bad_action', error: 'action must be "approve" or "deny"' };
}
