// Scratch-zone auto-approve: a Healer destructive call whose EVERY target resolves strictly inside
// a scratch zone runs without consent and leaves an audit_log row ('auto_approved_scratch') plus a
// Vitals history record. Unparseable, out-of-zone or unresolvable calls take the normal hold path.
// Protected-identity and global denies run first, so this only ever narrows what holds.

import os from 'node:os';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { resolveRealPathHardened, isProtectedIdentityPath } from '../agent/path-resolve.js';
import { homeDir } from '../home.js';
import { execCallText } from '../agent/brokers/exec-seam.js';

const logger = createLogger('healer-scratch-zone');

// Ephemeral work areas only (never ~/.dojo config, prompts, data, secrets or logs). Resolved through
// the hardened canonicalizer so a symlinked /tmp or $TMPDIR matches the real path a target resolves to.
const SCRATCH_ZONE_SOURCES = [
  '/tmp',
  os.tmpdir(),
  path.join(homeDir(), '.dojo', 'uploads'),
  path.join(homeDir(), '.dojo', 'tmp'),
];

const SCRATCH_ZONE_ROOTS: string[] = (() => {
  const roots = new Set<string>();
  for (const src of SCRATCH_ZONE_SOURCES) {
    const resolved = resolveRealPathHardened(src);
    if (resolved.resolved) roots.add(resolved.path);
  }
  return [...roots];
})();

// Only a single plain rm/rmdir with a literal arg list is auto-approvable: any shell metacharacter,
// quote, variable or glob forces the hold, since we cannot statically reason about what it deletes.
const SHELL_META_RE = /[;&|`$()<>*?[\]{}!"'\\\n\r]/;
// rm flag whitelist (recursive, force, directory); any other dash-arg forces the hold.
const RM_FLAG_RE = /^-[rRfd]+$/;

export interface ScratchZoneDecision {
  command: string;
  zones: string[];
}

/** A strictly-parseable rm/rmdir with every target strictly inside a scratch zone; null on ANY miss. */
export function evaluateScratchZoneAutoApprove(
  toolName: string,
  args: Record<string, unknown>,
): ScratchZoneDecision | null {
  if (toolName !== 'exec') return null;
  // An argv element holding a space would be split into two words below, so it holds instead.
  if (Array.isArray(args.argv) && args.argv.some((w) => typeof w !== 'string' || /\s/.test(w))) return null;
  const command = execCallText(toolName, args)?.trim() ?? '';
  if (!command || SHELL_META_RE.test(command)) return null;

  const tokens = command.split(/\s+/);
  const head = tokens[0];
  if (head !== 'rm' && head !== 'rmdir') return null;

  const targets: string[] = [];
  for (const tok of tokens.slice(1)) {
    if (tok.startsWith('-')) {
      // rmdir takes no such flags; only rm's recursive/force whitelist is allowed.
      if (head === 'rm' && RM_FLAG_RE.test(tok)) continue;
      return null;
    }
    targets.push(tok);
  }
  if (targets.length === 0) return null;

  const zones: string[] = [];
  for (const target of targets) {
    if (isProtectedIdentityPath(target)) return null;
    const resolved = resolveRealPathHardened(target);
    if (!resolved.resolved) return null; // fail closed
    const zone = SCRATCH_ZONE_ROOTS.find(
      (root) => resolved.path === root || resolved.path.startsWith(root + path.sep),
    );
    // Strictly under a zone: deleting a zone root itself (rm -rf /tmp) is not auto-approvable.
    if (!zone || resolved.path === zone) return null;
    zones.push(zone);
  }
  return { command, zones: [...new Set(zones)] };
}

/** Evaluate and record; true means auto-approved (runs once, no proposal filed). Writes audit and history. */
export function maybeAutoApproveHealerScratch(input: {
  agentId: string;
  toolName: string;
  args: Record<string, unknown>;
  kind: string;
}): boolean {
  const decision = evaluateScratchZoneAutoApprove(input.toolName, input.args);
  if (!decision) return false;

  const auditId = uuidv4();
  const actionId = uuidv4();
  const detail = JSON.stringify({
    outcome: 'auto_approved_scratch',
    kind: input.kind,
    command: decision.command,
    zones: decision.zones,
  });
  try {
    // audit_log.action_type is a fixed enum ('exec'); the outcome rides in detail.outcome.
    getDb().prepare(`
      INSERT INTO audit_log (id, agent_id, action_type, target, result, detail, created_at)
      VALUES (?, ?, 'exec', ?, 'success', ?, datetime('now'))
    `).run(auditId, input.agentId, decision.command.slice(0, 500), detail);
  } catch (err) {
    logger.warn('healer scratch auto-approve: audit write failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  try {
    getDb().prepare(`
      INSERT INTO healer_actions
        (id, diagnostic_id, category, description, agent_id, action_taken, result, created_at)
      VALUES (?, NULL, 'destructive_action', ?, ?, ?, 'success', datetime('now'))
    `).run(
      actionId,
      `Cleaned up files in a temporary work area (nothing you rely on): ${decision.command.slice(0, 200)}`,
      input.agentId,
      decision.command.slice(0, 500),
    );
  } catch (err) {
    logger.warn('healer scratch auto-approve: history write failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  // HealerVitals reloads on any healer:proposal frame; no proposal exists, so it carries the action id.
  try { broadcast({ type: 'healer:proposal', data: { id: actionId } }); } catch { /* best effort */ }

  logger.info('healer scratch-zone destructive auto-approved', {
    agentId: input.agentId, command: decision.command.slice(0, 120), zones: decision.zones,
  });
  return true;
}
