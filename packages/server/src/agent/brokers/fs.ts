// One door for "may this agent touch this path?", asked of a RESOLVED path so the
// answer cannot be about a different file from the one that opens. The stages run in a
// fixed order (global deny, trainer write-deny, grant rows, squad fallback), and that
// order is the guarantee: a later stage never re-opens what an earlier stage shut.

import path from 'node:path';
import { isTrainerAgent, isHealerAgent, isPrimaryAgent } from '../../config/platform.js';
import { dojoDir, homeDir, DOJO_SET_ASIDE } from '../../home.js';
import { foldPath } from '../fs-case.js';
import { isProtectedIdentityPath, listInside, sameFile, statOf } from '../path-resolve.js';
import { learningBatchOf, nightlyDraftsOnlyRefusal } from '../../techniques/learning.js';
import { hasSquadWorkspaceAccess } from '../squad-workspace.js';
import { denyRuleFor, tiersForKind, isSensitivePath, type DenyTier, type DenyViewer, type DenyViewerArg } from './deny.js';
import { evaluateRules, matchPathPattern, type Grant } from './grants.js';
import type { ResolvedPath } from './resolve.js';
import { allow, deny, type Verdict } from './types.js';

export type FsKind = 'fs_read' | 'fs_write';

/** Who an agent is to a scoped deny row. */
export const viewerFor = (agentId: string): DenyViewer => (isPrimaryAgent(agentId) ? 'main' : isHealerAgent(agentId) ? 'healer' : 'other');

/** The per-kind refusal wording; a Healer-log read names the bounded helper tools instead. */
function globalDenyReason(kind: FsKind, tier: DenyTier, rawPath: string, ruleId: string): string {
  if (tier === 'sensitive') {
    return `${rawPath} is on the sensitive-files block list (secrets.yaml, .env files, SSH keys, cloud credentials)`;
  }
  if (kind === 'fs_read' && !ruleId.startsWith('healer-')) return `Global deny: reading ${rawPath} is prohibited`;
  if (kind === 'fs_read') {
    return `Global deny: ${rawPath} is restricted. Use the engine helper tools (healer_recent_actions / healer_action_detail) to access this kind of data with bounded response size.`;
  }
  return `Global deny: writing to ${rawPath} is prohibited`;
}

/** Stage 1, isolated so the tool surface and the SHARE surface ask the same question;
 *  null when nothing denies. Both the lexical and resolved spellings are asked. */
export function globalDeny(kind: FsKind, resource: ResolvedPath, viewer?: DenyViewerArg, listing = false): Verdict | null {
  for (const tier of tiersForKind(kind)) {
    const lexicalRule = denyRuleFor(resource.lexical, tier, viewer, kind === 'fs_read', listing);
    if (lexicalRule) {
      return deny(lexicalRule.id, globalDenyReason(kind, tier, resource.raw, lexicalRule.id));
    }
    if (resource.real !== resource.lexical) {
      const realRule = denyRuleFor(resource.real, tier, viewer, kind === 'fs_read', listing);
      if (realRule) {
        return deny(
          realRule.id,
          `${globalDenyReason(kind, tier, resource.raw, realRule.id)} (it resolves to ${resource.real})`,
        );
      }
    }
  }
  return null;
}

/** THE SHARE SURFACE, the one answer to "may this file leave the Mac": never a secret file, a file hidden from every
 *  agent (viewer 'main' leaves out rows binding only helpers), any file directly in the data folder, or a hard link to any of them. */
export function shareDeny(resource: ResolvedPath, toolName: string): Verdict | null {
  const stat = statOf(resource.real);
  const isDir = stat?.isDirectory();
  // Inside a set-aside Dojo folder a path also stands for its place in ~/.dojo; the uninstall copy holds the database at its top.
  const [top, ...rest] = path.relative(homeDir(), resource.real).split(path.sep);
  const setAside = top.replace(/^\./, '').startsWith(DOJO_SET_ASIDE) ? [dojoDir(...rest), dojoDir('data', ...rest)] : [];
  // A hard link names protected bytes by a name no row can match, so ask identity instead: one inode with the keys
  // file or with a file in the data folder is that same file under a second name, and the same refusal covers it.
  const hardLinked = stat?.isFile() && stat.nlink > 1
    && [dojoDir('secrets.yaml'), ...listInside(dojoDir('data'))].some((p) => sameFile(stat, statOf(p)));
  for (const candidate of new Set([resource.lexical, resource.real, ...setAside])) {
    const inDataFolder = !isDir && foldPath(path.dirname(candidate)) === foldPath(dojoDir('data'));
    if (resource.realResolved && !hardLinked && !inDataFolder && !isSensitivePath(candidate) && !denyRuleFor(candidate, 'global_read', 'main')) continue;
    return deny(
      'sensitive-share',
      'sensitive path block list',
      `[BLOCKED] ${toolName} refused: ${resource.lexical} is on the sensitive-files block list ` +
        `(secrets.yaml, .env files, SSH keys, cloud credentials, the Dojo's data files). The DOJO never publishes ` +
        `secret files or reads them into the conversation. If you need something from this file, say so to the person you are talking to.`,
    );
  }
  return null;
}

/** The fs authorizer. `surface: 'share'` additionally asks the
 *  sensitive tier, what the share/pdf call sites do on top of the read permission.
 *  `surface: 'list'` tells the global deny the call returns names only. */
export function authorizeFs(
  grant: Grant,
  kind: FsKind,
  resource: ResolvedPath,
  surface: 'tool' | 'share' | 'list' = 'tool',
  toolName = 'this tool',
): Verdict {
  if (surface === 'share') {
    const shared = shareDeny(resource, toolName);
    if (shared) return shared;
  }

  // A scoped row binds every agent except the one it names, so the viewer is derived from the grant's agent.
  const globallyDenied = globalDeny(kind, resource, () => viewerFor(grant.agentId), surface === 'list');
  if (globallyDenied) return globallyDenied;
  // A path the disk opens but will not name can be matched against no row: only the main agent uses it.
  if (!resource.realResolved && !isPrimaryAgent(grant.agentId)) return deny('unresolved-path', `${resource.raw} does not resolve to a file the disk can name`);

  // The trainer's broad file_write never re-opens the owner's identity/profile or
  // platform config: this runs ahead of the allow AND the squad fallback.
  if (kind === 'fs_write' && isTrainerAgent(grant.agentId) && isProtectedIdentityPath(resource.raw)) {
    return deny(
      'trainer-identity-write',
      `Global deny: writing to ${resource.raw} is not permitted (owner identity/config files are protected from the technique trainer)`,
    );
  }

  // The nightly learning turn saves drafts through save_technique; no file write of its own reaches a saved technique.
  if (kind === 'fs_write' && [resource.lexical, resource.real].some((p) => matchPathPattern(dojoDir('techniques', '**'), p)) && learningBatchOf(grant.agentId)) {
    return deny('learning-turn-drafts-only', nightlyDraftsOnlyRefusal(grant.agentId, `writing to ${resource.raw}`)!);
  }

  // A listing also asks for the folder with its slash, so `X/**` covers listing X; publishing X stays apart.
  const verdict = evaluateRules(grant, kind, (pattern) =>
    matchPathPattern(pattern, resource.lexical) || (surface === 'list' && matchPathPattern(pattern, `${resource.lexical}/`)));
  if (verdict.decided && verdict.allowed) return allow(verdict.pattern);
  if (verdict.decided && !verdict.allowed) {
    return deny(verdict.pattern, `${kind} denied by agent policy for path: ${resource.raw}`);
  }

  // The squad-workspace fallback: an agent in a squad gets read+write inside that
  // technique's directory; stage 1 already ran, so no globally denied path re-opens here.
  if (hasSquadWorkspaceAccess(grant.agentId, resource.raw)) {
    return allow('squad-workspace');
  }

  const accessList = kind === 'fs_read' ? grant.manifest.file_read : grant.manifest.file_write;
  const configured = accessList === '*' || Array.isArray(accessList);
  const legacyKind = kind === 'fs_read' ? 'file_read' : 'file_write';
  return deny(
    'no-grant',
    configured
      ? `${legacyKind} not allowed for path: ${resource.raw}. Your folders are set by the agent that made you, or by the owner on the Access panel; ask them to widen ${legacyKind}.`
      : `${legacyKind} not configured for this agent`,
  );
}
