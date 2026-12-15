// Healer destructive-approval routing. A held Healer tool call files ONE owner-approval row in
// healer_proposals (bound token, canonical signature and the exact call) instead of waking the primary
// agent; the owner's yes runs that exact call (gateway/routes/healer.ts). Owns the surface selector, the
// held action's plain description and proposal filing. It renders no UI.

import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { withOutboundAsyncIfAbsent, PLATFORM_SENDER } from '../agent/v2/outbound.js';
import { execCallText } from '../agent/brokers/exec-seam.js';
import { execSimpleCommands, commandWords } from '../agent/exec-grammar.js';
import { healerApprovalText, healerApprovalBody } from '../agent/engine-lines.js';
import { tellAgentWhatDojoSent } from '../agent/dojo-voice.js';
import { getPrimaryAgentId } from '../config/platform.js';
import { refersToDojoDatabase } from '../agent/brokers/dojo-redirect.js';
import { resolveProcessCwd } from '../agent/tools/process-run.js';
import { tellOwnerHealerAsks } from './owner-notices.js';

const logger = createLogger('healer-approval-routing');

// Must match DiagnosticItem's severity union (item-cap.ts).
export type EngineSeverity = 'critical' | 'warning' | 'info';

export type HealerApprovalUrgency = 'routine' | 'urgent';
export type HealerApprovalSurface = 'vitals' | 'imessage';

export interface HealerApprovalRouting {
  urgency: HealerApprovalUrgency;
  surface: HealerApprovalSurface;
}

/**
 * Pure surface selector (no model judgment, no I/O): 'imessage' only when engine severity is CRITICAL,
 * the owner is away and iMessage is enabled; everything else queues in Vitals.
 * Expiry keys on surface: 'imessage' uses the 60-minute gate clock (destructive-gate.ts), the rest 14 days.
 */
export function selectHealerApprovalRouting(input: {
  engineSeverity?: EngineSeverity | null;
  presence: 'in_dojo' | 'away';
  imessageEnabled: boolean;
}): HealerApprovalRouting {
  const criticalTexted =
    input.engineSeverity === 'critical' && input.presence === 'away' && input.imessageEnabled;
  const surface: HealerApprovalSurface = criticalTexted ? 'imessage' : 'vitals';
  const urgency: HealerApprovalUrgency = criticalTexted ? 'urgent' : 'routine';
  return { urgency, surface };
}

/** Every string inside a call's arguments, however deep. */
const stringLeaves = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(stringLeaves)
    : v !== null && typeof v === 'object' ? Object.values(v).flatMap(stringLeaves) : [];

/** A held call is critical when it touches the Dojo's data or names an agent in error or paused. */
export function heldActionSeverity(argsJson: string | null | undefined): EngineSeverity {
  let leaves: string[] = [];
  try { leaves = stringLeaves(JSON.parse(argsJson ?? '{}')); } catch { /* an unreadable call names nothing */ }
  if (leaves.some(refersToDojoDatabase)) return 'critical';
  const broken = getDb().prepare("SELECT id, name FROM agents WHERE status IN ('error', 'paused')").all() as Array<{ id: string; name: string }>;
  const named = (word: string): RegExp => new RegExp(`(^|[^\\w])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w])`, 'i');
  return broken.some((a) => leaves.some((s) => named(a.id).test(s) || named(a.name).test(s))) ? 'critical' : 'warning';
}

export interface FileHealerApprovalInput {
  agentId: string;
  agentName: string;
  toolName: string;
  signature: string;
  kind: string;
  /** True for a live gate hold; recorded only, routing uses engine severity plus presence. */
  heldDirectDestructiveCall: boolean;
  engineSeverity?: EngineSeverity | null;
  // Full argument JSON of the held call (exact-call contract).
  argsJson?: string | null;
}

export interface FileHealerApprovalResult {
  proposalId: string;
  token: string;
  urgency: HealerApprovalUrgency;
  surface: HealerApprovalSurface;
  refusal: string;
  /** True when filed cleanly (a non-error "queued" result); false only when filing failed. */
  queued: boolean;
}

/** A string over `room` characters, cut in the middle with "..." so its start and end both show. */
const clip = (s: string, room: number): string => (s.length <= room ? s : `${s.slice(0, room / 2 - 2)}...${s.slice(1 - room / 2)}`);

/** Whole items that fit the room (one over-long item is clipped), then "and N more": the sentence after it stays. */
function nameList(all: string[], room = 160): string {
  const items = all.map((s) => clip(s, room));
  let n = 1;
  while (n < items.length && items.slice(0, n + 1).join(', ').length <= room) n++;
  return items.slice(0, n).join(', ') + (n < items.length ? ` and ${items.length - n} more` : '');
}

/** A shell word as written, quotes off; null when it holds an escape, a variable, a glob, a redirect or other syntax,
 *  or is a quoted `~` (the shell does not expand it there, so it is no home path). */
const unquote = (w: string): string | null => {
  const q = /^(["'])(.*)\1$/.exec(w);
  const v = q?.[2] ?? w;
  return (q && v.startsWith('~')) || /[\\$`*?[\]{}()"'<>|;&]/.test(v) ? null : v;
};

/** One plain sentence for a held call: what will be done, to what, and what it affects. It names only what it can
 *  read exactly (argv as given, a shell line through the engine's splitter). */
export function describeHeldAction(toolName: string, argsJson: string | null | undefined): string {
  let args: Record<string, unknown> = {};
  try { args = JSON.parse(argsJson ?? '{}') as Record<string, unknown>; } catch { /* an unreadable call reads as the general case */ }
  const filePath = typeof args.path === 'string' ? args.path : '';
  if (filePath && /^file_(write|patch|append)$/.test(toolName)) {
    return `Change the file "${clip(path.basename(filePath), 80)}" in ${clip(path.dirname(filePath), 80)}. `
      + 'It holds an agent\'s identity or the Dojo\'s settings, and its current contents would change.';
  }
  const argv = Array.isArray(args.argv) ? args.argv : null;
  const cmds: Array<Array<string | null>> = argv
    ? (argv.every((w) => typeof w === 'string') ? [argv as string[]] : [])
    : execSimpleCommands(execCallText(toolName, args) ?? '').map((c) => commandWords(c).map(unquote));
  let [head, ...rest] = cmds.length === 1 ? cmds[0] : [];
  if (head === 'sudo') {   // look through sudo to the command it runs
    [head, ...rest] = rest.slice(Math.max(0, rest.findIndex((w) => !w?.startsWith('-'))));
  }
  const targets = rest.filter((w) => !w?.startsWith('-'));
  if ((head === 'rm' || head === 'rmdir') && targets.length > 0 && targets.every((t) => t !== null && !t.startsWith('..'))) {
    const folder = resolveProcessCwd(args.cwd).cwd ?? process.cwd();
    const named = (targets as string[]).map((t) => (/^[/~]/.test(t) ? t : `"${clip(t, 80)}" in ${folder}`));
    const recursive = rest.some((w) => /^-[a-zA-Z]*[rR]|^--recursive$/.test(w ?? ''));
    return `Delete ${nameList(named)}${recursive ? ', including everything inside' : ''}. `
      + 'Deleted files do not go to the Trash and cannot be brought back.';
  }
  const paths = [...new Set(cmds.flat().filter((w): w is string => !!w && /^(~|\.{0,2})\//.test(w)))];
  return `Run a command${cmds.length > 1 ? ' line' : ''} on this Mac that can delete or overwrite files.${paths.length ? ` It touches ${nameList(paths)}.` : ''}`;
}

/**
 * File the single owner-approval row for a HELD Healer call and return the tool-result text. Presence is
 * read via dynamic import so the loop gate's static import graph stays free of the iMessage bridge.
 */
export async function fileHealerApprovalProposal(
  input: FileHealerApprovalInput,
): Promise<FileHealerApprovalResult> {
  let presence: 'in_dojo' | 'away' = 'in_dojo';
  let imessageEnabled = false;
  try {
    const presenceMod = await import('../services/presence.js');
    presence = presenceMod.getPresence();
    imessageEnabled = presenceMod.isImessageConfigured();
  } catch (err) {
    // Presence unavailable: default to in_dojo (quiet Vitals lane); never block the hold on it.
    logger.warn('healer approval-routing: presence lookup failed, defaulting to in_dojo', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const routing = selectHealerApprovalRouting({
    engineSeverity: input.engineSeverity ?? null,
    presence,
    imessageEnabled,
  });

  const proposalId = uuidv4();
  const token = uuidv4();
  // Severity is the Vitals badge tone: red for the texted class, amber for a quiet consent. The wording is
  // engine-fixed plain language (never model-authored); the exact call rides in approval_args_json.
  const severity = routing.surface === 'imessage' ? 'critical' : 'warning';
  const title = 'A cleanup change is waiting for your OK';
  const what = describeHeldAction(input.toolName, input.argsJson);
  const description = healerApprovalBody(what);
  const proposedFix = what;
  const evidence = JSON.stringify([
    'It paused on its own because this kind of change can delete or overwrite files.',
    'Nothing will happen unless you approve it. Declining leaves everything as it is.',
  ]);

  try {
    getDb().prepare(`
      INSERT INTO healer_proposals
        (id, category, severity, title, description, proposed_fix, status, agent_id,
         evidence_json, urgency, surface, approval_token, approval_signature, approval_args_json, created_at)
      VALUES (?, 'destructive_action', ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(
      proposalId,
      severity,
      title,
      description,
      proposedFix,
      input.agentId,
      evidence,
      routing.urgency,
      routing.surface,
      token,
      input.signature,
      input.argsJson ?? null,
    );
  } catch (err) {
    logger.error('healer approval-routing: failed to file approval proposal', {
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      proposalId,
      token,
      urgency: routing.urgency,
      surface: routing.surface,
      queued: false,
      refusal:
        `[BLOCKED by engine: destructive-action gate] This ${input.kind} needs the owner's ` +
        `approval, and the request could not be filed. Do not retry it; move on to other work.`,
    };
  }

  try {
    broadcast({
      type: 'healer:proposal',
      data: {
        id: proposalId,
        title,
        severity,
        urgency: routing.urgency,
        surface: routing.surface,
      },
    });
  } catch { /* best effort, the row is already filed pending */ }

  // A filing stands the owner's card: it counts the pending queue itself.
  tellOwnerHealerAsks(true);

  logger.warn('healer approval-routing: destructive call held for owner approval', {
    agentId: input.agentId,
    toolName: input.toolName,
    proposalId,
    urgency: routing.urgency,
    surface: routing.surface,
  });

  // Owner away with iMessage on: text the request. The proposal already stands in Vitals, so a send
  // failure is fail-open (logged, never lost).
  if (routing.surface === 'imessage') {
    await sendHealerApprovalRequestOverIMessage(proposalId, what);
  }

  // A NON-error "queued" result so the turn continues: tell the agent to move on, not wait. If the owner
  // approves, the engine runs the exact call itself.
  const refusal =
    `[Queued for the owner] This ${input.kind} could delete or overwrite something, so it is ` +
    `now waiting in the Healer section of the owner's dashboard for a yes or no. This is not an ` +
    `error and nothing is blocked. Do NOT retry it, do NOT wait on it, and do NOT try another ` +
    `way around it. Move on to your other work or finish your turn. If the owner approves it, ` +
    `the Dojo runs this exact action itself and tells you the result; you do not need to do anything.`;

  return { proposalId, token, urgency: routing.urgency, surface: routing.surface, queued: true, refusal };
}

/**
 * Text the owner an approval request for an 'imessage'-surface proposal. The reply must name the short
 * id (first 8 chars of the proposal id); a bare yes/no is ordinary chat.
 * The bridge is imported dynamically so loop.ts -> approval-routing.ts never statically links it.
 */
async function sendHealerApprovalRequestOverIMessage(proposalId: string, what: string): Promise<void> {
  const shortId = proposalId.slice(0, 8);
  // Labelled "Dojo:" (never "I"); the main agent is told what was sent, below.
  const text = healerApprovalText(shortId, what);

  try {
    const bridge = await import('../services/imessage-bridge.js');
    const owner = bridge.getDefaultSender();
    if (!owner) {
      logger.error('healer approval-routing: no owner iMessage address on file; approval stays in Vitals only', {
        proposalId,
      });
      return;
    }
    // A platform outbound, not an agent's: the healer speaks for the box.
    const sent = await withOutboundAsyncIfAbsent(
      { agentId: PLATFORM_SENDER, tool: 'healer-approval', channel: 'imessage', recipientId: owner },
      () => bridge.sendIMessageText(owner, text),
    ).then(bridge.toldOutcome, () => 'failed' as const);
    {
      const mainAgent = getPrimaryAgentId();
      if (mainAgent) tellAgentWhatDojoSent({ agentId: mainAgent, recipient: 'the owner (by iMessage)', text, sent, why: 'to ask the owner to approve a change the Healer wants to make' });
    }
    if (sent !== 'sent') {
      logger.error('healer approval-routing: iMessage approval send failed; approval stays in Vitals', {
        proposalId,
      });
      return;
    }
    logger.info('healer approval-routing: approval request texted to owner', { proposalId });
  } catch (err) {
    logger.error('healer approval-routing: iMessage approval send threw; approval stays in Vitals', {
      proposalId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
