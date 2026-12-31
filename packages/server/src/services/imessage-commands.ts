// Built-in iMessage command handlers.

import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { terminateAgent } from '../agent/spawner.js';
import { liveAgentsNamed, severalNamed, type LiveAgentByName } from '../agent/tool-helpers.js';
import { getPrimaryAgentId, getPrimaryAgentName } from '../config/platform.js';
import { dojoVoice } from '../agent/dojo-voice.js';
import { busyWith } from '../agent/agent-status.js';
import { getDailySpend } from '../costs/spend.js';
import { getResourceInfo } from './resource-monitor.js';

const logger = createLogger('imessage-commands');

import { parseStrictCommand, parseApproveDeny, firstLineOf, type ApproveDenyCommand } from './owner-command-words.js';

const COMMAND_MAX_AGE_MS = 15 * 60_000;
const OLD_COMMAND_REPLY = 'That command was sent more than 15 minutes ago, so it was not run. Send it again to run it.';

/**
 * Handle an inbound iMessage command from a bridged sender. Every command (status, stop, kill and the
 * approve/deny lane) mutates platform state, so the sender MUST resolve to the is_primary safe-sender (the
 * owner) first. A non-owner's command text is not a command: null, so it flows to the primary agent as an
 * ordinary message and never leaks the command surface.
 *
 * @param text          raw inbound message text
 * @param senderAddress the sender's iMessage address (phone / Apple ID)
 * @param sentAtMs      when it was sent (ms since 1970), if known: a command older than 15 minutes is not run
 */
export async function handleIMCommand(text: string, senderAddress: string, sentAtMs?: number | null): Promise<string | null> {
  const reply = await routeIMCommand(text, senderAddress, sentAtMs);
  if (reply === null) return null;
  return dojoVoice(reply);   // the Dojo speaking; the bridge tells the agent once the send is done
}

async function routeIMCommand(text: string, senderAddress: string, sentAtMs?: number | null): Promise<string | null> {
  const trimmed = text.trim().toLowerCase();

  // Resolve the sender to the owner safe-sender row. Dynamic import avoids a bridge<->commands static cycle.
  const { getSafeSenders, findSafeSenderByAddress } = await import('./imessage-bridge.js');
  const senderRecord = findSafeSenderByAddress(getSafeSenders(), senderAddress);
  const isOwner = !!senderRecord?.is_primary;
  return runCommand(trimmed, isOwner, senderRecord, sentAtMs);
}

/**
 * A CONFIRMED owner email is the owner speaking (`mail-owner-intake.ts` was the gate), so this runs the SAME
 * command and approval handler a text reaches, with the same age limit. Null when the words are not a command.
 */
export async function handleConfirmedOwnerEmailWords(words: string, sentAtMs?: number): Promise<string | null> {
  return runCommand(firstLineOf(words), true, undefined, sentAtMs);
}

async function runCommand(trimmed: string, isOwner: boolean, senderRecord: unknown, sentAtMs?: number | null): Promise<string | null> {
  const tooOld = sentAtMs != null && Date.now() - sentAtMs > COMMAND_MAX_AGE_MS;
  // 1. Strict, unambiguous platform commands.
  const strict = parseStrictCommand(trimmed);
  if (strict) {
    if (!isOwner) {
      logger.warn('iMessage command refused: sender is not the owner', {
        command: strict.kind,
        knownSender: !!senderRecord,
      });
      return null; // flows on as an ordinary message; never leak the command surface
    }
    // A kill text is a command only once its name matches a live agent, so killNamedAgent makes its own age check.
    if (tooOld && strict.kind !== 'kill-named') return OLD_COMMAND_REPLY;
    switch (strict.kind) {
      case 'status': return getStatusReport();
      case 'stop': return stopPrimaryWork();
      case 'kill-all': return killAllAgents();
      case 'kill-named': return killNamedAgent(strict.name, tooOld);
    }
  }

  // 2. Approve/deny lane (gated the same way): only "yes <id>"/"no <id>" reach here; a bare reply parsed as null above.
  const approveDeny = parseApproveDeny(trimmed);
  if (approveDeny) {
    if (!isOwner) {
      // An explicit approval attempt (it carried an id) by a non-owner: log it
      // and flow on as ordinary chat, never leak the approval surface.
      logger.warn('iMessage approval refused: sender is not the owner', {
        action: approveDeny.kind,
        knownSender: !!senderRecord,
      });
      return null;
    }
    return handleApproveDeny(approveDeny, tooOld);
  }

  // Not a command, so return null to forward to the primary agent.
  return null;
}

/**
 * Resolves an approval from the iMessage lane through the SAME core as the dashboard route
 * (resolveHealerProposal), so the two surfaces cannot drift. Only pending imessage-surface proposals are reachable.
 */
async function handleApproveDeny(cmd: ApproveDenyCommand, tooOld: boolean): Promise<string | null> {
  const db = getDb();
  const pending = db.prepare(`
    SELECT id FROM healer_proposals
    WHERE status = 'pending' AND surface = 'imessage'
    ORDER BY created_at DESC
  `).all() as Array<{ id: string }>;

  // Nothing to act on: let "yes <id>" whose proposal already resolved flow on
  // to the agent as an ordinary reply rather than erroring.
  if (pending.length === 0) return null;
  if (tooOld) return OLD_COMMAND_REPLY;

  // The id is mandatory (parseApproveDeny guarantees it): the owner must name the exact pending proposal,
  // with no "newest pending" fallback a bare reply could hit.
  const wanted = cmd.shortId.toLowerCase();
  const [target, another] = pending.filter(p => p.id.toLowerCase().startsWith(wanted));
  if (!target) return 'No pending approval matches that.';
  if (another) return 'More than one pending approval starts with that code. Nothing was decided: send the whole code.';

  const { resolveHealerProposal } = await import('../gateway/routes/healer.js');
  const result = resolveHealerProposal({ id: target.id, action: cmd.kind, note: null });
  if (!result.ok) {
    // Raced (resolved on another surface between our read and the write).
    return 'No pending approval matches that.';
  }
  return cmd.kind === 'approve'
    ? 'Approved. The helper will make the change shortly and confirm.'
    : 'Denied. Nothing was changed.';
}

function getStatusReport(): string {
  try {
    const db = getDb();

    const agentCount = (db.prepare(`
      SELECT COUNT(*) as count FROM agents WHERE status NOT IN ('terminated')
    `).get() as { count: number }).count;

    const busy = busyWith();

    const primaryStatus = (db.prepare(
      'SELECT status FROM agents WHERE id = ?'
    ).get(getPrimaryAgentId()) as { status: string } | undefined)?.status ?? 'unknown';

    const { memory } = getResourceInfo();

    const uptime = process.uptime();
    const hours = Math.floor(uptime / 3600);
    const mins = Math.floor((uptime % 3600) / 60);

    return [
      'Status report',
      `${getPrimaryAgentName()}: ${primaryStatus}`,
      `Agents: ${agentCount} active (${busy.length ? `busy: ${busy.join(', ')}` : 'none busy'})`,
      `Memory: ${memory.free}MB free / ${memory.total}MB total`,
      `Cost in the last 24 hours: $${getDailySpend().toFixed(4)}`,
      `Uptime: ${hours}h ${mins}m`,
    ].join('\n');
  } catch (err) {
    logger.error('Failed to generate status report', {
      error: err instanceof Error ? err.message : String(err),
    });
    return 'Error generating status report.';
  }
}

function killAllAgents(): string {
  try {
    const db = getDb();
    const agents = db.prepare(`
      SELECT id, name FROM agents
      WHERE status NOT IN ('terminated') AND agent_type = 'standard' AND classification != 'sensei'
    `).all() as Array<{ id: string; name: string }>;

    if (agents.length === 0) {
      return 'No active sub-agents to terminate.';
    }

    for (const agent of agents) {
      terminateAgent(agent.id, 'Killed via iMessage command', true);
    }

    return `Terminated ${agents.length} agent(s): ${agents.map(a => a.name).join(', ')}`;
  } catch (err) {
    logger.error('Failed to kill all agents', {
      error: err instanceof Error ? err.message : String(err),
    });
    return 'Error terminating agents.';
  }
}

async function killNamedAgent(name: string, tooOld: boolean): Promise<string | null> {
  try {
    const wanted = name.trim();
    const byId = getDb().prepare("SELECT id, name, status, created_at FROM agents WHERE id = ? AND status != 'terminated'").get(wanted) as LiveAgentByName | undefined;
    const named = byId ? [byId] : liveAgentsNamed(wanted);

    // No live agent has that name: the text was ordinary chat, however old. The main agent's own name stops its work only.
    if (named.length === 0) return null;
    if (tooOld) return OLD_COMMAND_REPLY;
    const main = named.find((a) => a.id === getPrimaryAgentId());
    if (main) return stopPrimaryWork(`Stopped ${main.name}'s work. ${main.name} is still here.`);
    if (named.length > 1) return severalNamed(wanted, named, 'Text "kill <id>" with the id of the one you mean.');

    const [agent] = named;
    terminateAgent(agent.id, 'Killed via iMessage command', true);
    return `Terminated agent "${agent.name}" (${agent.id}).`;
  } catch (err) {
    logger.error('Failed to kill named agent', {
      error: err instanceof Error ? err.message : String(err),
      name,
    });
    return `Error terminating agent "${name}".`;
  }
}

/** The owner's Stop on the main agent: the one call the dashboard button makes. `lead` replaces the opening sentence
 *  (the kill text names the agent); the words are `stopSaid`'s, the same the dashboard shows. */
async function stopPrimaryWork(lead?: string): Promise<string> {
  try {
    const { stopByOwner, stopSaid } = await import('../agent/runtime.js');
    const r = stopByOwner(getPrimaryAgentId());
    return r.nothingRunning ? 'Nothing was running.' : stopSaid(r, lead);
  } catch (err) {
    logger.error('Failed to stop the main agent', { error: err instanceof Error ? err.message : String(err) });
    return 'Error stopping the agent.';
  }
}
