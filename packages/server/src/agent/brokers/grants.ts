// A grant is rules {effectKind, mode, pattern} projected from the agent's manifest on each
// read; deny is tried before allow. The global deny stays hard-coded in deny.ts, never a rule:
// a rule comes from a manifest, and a manifest can be edited.

import { APPLESCRIPT_GRANTS, type PermissionManifest } from '@dojo/shared';
import { macOpens } from '../mac/contract.js';
import { getAgentPermissions } from '../manifest.js';
import { matchAgentPathGlob, matchAgentGlob } from '../path-resolve.js';

/** Effect kinds a grant rule speaks. proc and shell are a SPLIT of the old exec
 *  kind, not new authority; applescript is its own class, not a system_control string. */
export type GrantEffectKind =
  | 'fs_read' | 'fs_write'
  | 'proc' | 'shell' | 'applescript'
  | 'net' | 'spawn' | 'system_control';

export type GrantMode = 'allow' | 'deny';

export interface GrantRule {
  readonly effectKind: GrantEffectKind;
  readonly mode: GrantMode;
  readonly pattern: string;
}

export interface Grant {
  readonly agentId: string;
  readonly manifest: PermissionManifest;
  readonly rules: readonly GrantRule[];
}

/** THE PROJECTION: the only thing that turns a manifest into rules. */
export function projectManifestToRules(manifest: PermissionManifest): GrantRule[] {
  const rules: GrantRule[] = [];
  const push = (effectKind: GrantEffectKind, mode: GrantMode, pattern: string): void => {
    rules.push({ effectKind, mode, pattern });
  };

  // '*' or a pattern list; anything else yields no allow rules, and no rule means no access.
  for (const [field, kind] of [['file_read', 'fs_read'], ['file_write', 'fs_write']] as const) {
    const value = manifest[field];
    if (value === '*') push(kind, 'allow', '*');
    else if (Array.isArray(value)) for (const p of value) push(kind, 'allow', p);
  }

  // `exec_allow` projects to BOTH kinds: the one exec door predates the split and WAS
  // a shell (its checks read only each inner command's base), so dropping the shell
  // side would delete live reach; declared shell_* lists REPLACE the shell projection.
  const shellAllow = manifest.shell_allow ?? manifest.exec_allow ?? [];
  const shellDeny = manifest.shell_deny ?? manifest.exec_deny ?? [];
  for (const p of manifest.exec_deny ?? []) push('proc', 'deny', p);
  for (const p of manifest.exec_allow ?? []) push('proc', 'allow', p);
  for (const p of shellDeny) push('shell', 'deny', p);
  for (const p of shellAllow) push('shell', 'allow', p);

  const net = manifest.network_domains;
  if (net === '*') push('net', 'allow', '*');
  else if (Array.isArray(net)) for (const d of net) push('net', 'allow', d);

  if (manifest.can_spawn_agents) push('spawn', 'allow', '*');

  // Typed string[] but a stored manifest may hold '*': read it both ways, as the ladder did.
  const control = manifest.system_control as string[] | '*' | undefined;
  if (control === '*') push('system_control', 'allow', '*');
  else if (Array.isArray(control)) for (const c of control) push('system_control', 'allow', c);

  // applescript is its own class: only a LIST naming it (or applescript_run) projects
  // rules here; the system_control rules above are unchanged and cover their own categories.
  if (Array.isArray(control)) {
    for (const c of control) {
      if (APPLESCRIPT_GRANTS.includes(c)) push('applescript', 'allow', c);
    }
  }

  return rules;
}

/** A grant from a manifest in hand (a proposed child's, say). */
export function grantForManifest(agentId: string, manifest: PermissionManifest): Grant {
  return { agentId, manifest, rules: projectManifestToRules(manifest) };
}

/** The grant the brokers authorize an agent against: its permissions as they are now. */
export function grantFor(agentId: string): Grant {
  return grantForManifest(agentId, getAgentPermissions(agentId));
}

export type RuleVerdict =
  | { readonly decided: true; readonly allowed: false; readonly pattern: string }
  | { readonly decided: true; readonly allowed: true; readonly pattern: string }
  | { readonly decided: false };

/** One effect kind's rules against a candidate, deny first. `match` comes from the
 *  caller: paths fold and glob, commands glob, domains suffix-match; they differ. */
export function evaluateRules(
  grant: Grant,
  effectKind: GrantEffectKind,
  match: (pattern: string, mode: GrantMode) => boolean,
): RuleVerdict {
  const forKind = grant.rules.filter((r) => r.effectKind === effectKind);
  // deny before allow
  for (const rule of forKind.filter((r) => r.mode === 'deny')) {
    if (match(rule.pattern, 'deny')) return { decided: true, allowed: false, pattern: rule.pattern };
  }
  for (const rule of forKind.filter((r) => r.mode === 'allow')) {
    if (match(rule.pattern, 'allow')) return { decided: true, allowed: true, pattern: rule.pattern };
  }
  return { decided: false };
}

/** One Mac tool's rules, named by `*`, its category, its own name or the name of a tool it replaced; AppleScript has a kind of its own. */
export function evaluateMacControl(grant: Grant, category: string, toolName: string): RuleVerdict {
  return evaluateRules(grant, category === 'applescript' ? 'applescript' : 'system_control', (pattern) =>
    pattern === '*' || pattern === category || pattern === toolName || macOpens(pattern, category));
}

/** Path matching: `*` is every path, anything else a path glob. */
export function matchPathPattern(pattern: string, absPath: string): boolean {
  return pattern === '*' || matchAgentPathGlob(pattern, absPath);
}

/** Domain matching: `*`, the domain itself, or any subdomain of it. */
export function matchDomainPattern(pattern: string, domain: string): boolean {
  return pattern === '*' || domain === pattern || domain.endsWith('.' + pattern);
}

/** Command matching: glob on the line or the base command, a star spanning any text. */
export function matchCommandPattern(pattern: string, trimmed: string, baseCommand: string): boolean {
  return pattern === '*' || matchAgentGlob(pattern, trimmed, true) || matchAgentGlob(pattern, baseCommand, true);
}

/** The deny-side command shape; a `"prefix *"` rule also denies the bare prefix. */
export function matchCommandDenyPattern(pattern: string, trimmed: string): boolean {
  return matchAgentGlob(pattern, trimmed, true) || (pattern.endsWith(' *') && trimmed === pattern.slice(0, -2));
}
