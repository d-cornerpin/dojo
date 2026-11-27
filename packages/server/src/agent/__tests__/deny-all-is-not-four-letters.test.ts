// Proves that file permissions of 'none' survive artifact-path widening as the string, project no
// allow rules, are refused as not configured, and behave exactly like the empty list at scoping.

import { describe, it, expect, vi } from 'vitest';
import type { PermissionManifest } from '@dojo/shared';

// DB-backed guards answer "no" here: stubbed so a verdict can only come from the manifest itself.
vi.mock('../squad-workspace.js', () => ({
  hasSquadWorkspaceAccess: () => false,
}));
vi.mock('../../config/platform.js', () => ({
  isTrainerAgent: () => false,
  isPrimaryAgent: () => false,
}));
import { PRIMARY_AGENT_PERMISSIONS, artifactPathFor, artifactDirFor, withArtifactPaths } from '../manifest.js';
import { resolveChildScope, scopeExcesses } from '../scope.js';
import { projectManifestToRules, grantForManifest } from '../brokers/grants.js';
import { authorizeFs } from '../brokers/fs.js';
import { resolvePathArg } from '../brokers/resolve.js';

const AGENT = 'deny-all-agent';

// Deny-all on both path fields; the other fields as a live row stores them.
function denyAll(): PermissionManifest {
  return { ...PRIMARY_AGENT_PERMISSIONS, file_read: 'none', file_write: 'none' };
}

// The real broker verdict for one path, through the real path resolver.
function verdict(manifest: PermissionManifest, kind: 'fs_read' | 'fs_write', raw: string) {
  const resolved = resolvePathArg(raw);
  if (!resolved.ok) throw new Error(`fixture did not resolve: ${raw}`);
  return authorizeFs(grantForManifest(AGENT, manifest), kind, resolved.value);
}

// Every widening path must leave the 'none' scalar intact, not spread it into a list.

describe('A — `none` stays `none` through the artifact-path widening', () => {
  it('does not become a list of characters', () => {
    const scoped = withArtifactPaths(denyAll(), AGENT);

    expect(scoped.file_write).toBe('none');
    expect(scoped.file_read).toBe('none');
    expect(Array.isArray(scoped.file_write)).toBe(false);
    expect(Array.isArray(scoped.file_read)).toBe(false);
    expect(scoped.file_write).not.toEqual(['n', 'o', 'n', 'e', artifactPathFor(AGENT)]);
    expect(scoped.file_read).not.toEqual(['n', 'o', 'n', 'e', artifactPathFor(AGENT)]);
  });

  it('NEGATIVE CONTROL — a list parent still gains the artifact directory (T5)', () => {
    const scoped = withArtifactPaths(
      { ...PRIMARY_AGENT_PERMISSIONS, file_read: ['/tmp/**'], file_write: ['/tmp/**'] },
      AGENT,
    );
    // Reads gain the bare directory too: listing a directory is a read of its node.
    expect(scoped.file_read).toEqual(['/tmp/**', artifactPathFor(AGENT), artifactDirFor(AGENT)]);
    expect(scoped.file_write).toEqual(['/tmp/**', artifactPathFor(AGENT)]);
  });

  it('NEGATIVE CONTROL — `*` is still left alone rather than enumerated', () => {
    const scoped = withArtifactPaths(PRIMARY_AGENT_PERMISSIONS, AGENT);
    expect(scoped.file_read).toBe('*');
    expect(scoped.file_write).toBe('*');
  });

  it('survives the create/spawn path through `resolveChildScope`', () => {
    // The child's row stores this object as JSON, so the round-trip below must hold too.
    const resolved = resolveChildScope(
      { file_read: 'none', file_write: 'none' },
      PRIMARY_AGENT_PERMISSIONS,
      AGENT,
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.manifest.file_write).toBe('none');
    expect(resolved.manifest.file_read).toBe('none');
    const stored = JSON.parse(JSON.stringify(resolved.manifest)) as PermissionManifest;
    expect(stored.file_write).toBe('none');
  });

  it('a child of a deny-all parent cannot be widened past it', () => {
    const refused = resolveChildScope(
      { file_write: ['/tmp/**'] },
      denyAll(),
      'grandchild',
    );
    expect(refused.ok).toBe(false);
  });
});

// Deny-all must project no allow rules, and the refusal must say "not configured".

describe('B — deny-all projects NO allow rule, so the letters are not grants', () => {
  it('yields no fs_write / fs_read allow rows at all', () => {
    const rules = projectManifestToRules(withArtifactPaths(denyAll(), AGENT));

    const writes = rules.filter((r) => r.effectKind === 'fs_write' && r.mode === 'allow');
    const reads = rules.filter((r) => r.effectKind === 'fs_read' && r.mode === 'allow');
    expect(writes).toEqual([]);
    expect(reads).toEqual([]);

    // The letters spreading 'none' would yield, named so none can ever become a pattern.
    const patterns = rules.map((r) => r.pattern);
    for (const letter of ['n', 'o', 'e']) {
      expect(patterns, `single letter ${letter} must never be a pattern`).not.toContain(letter);
    }
  });

  it('a deny-all agent is refused a write, AND told it is not configured', () => {
    const scoped = withArtifactPaths(denyAll(), AGENT);

    const write = verdict(scoped, 'fs_write', '/tmp/whatever.txt');
    expect(write.allowed).toBe(false);
    expect(write.reason ?? '').toMatch(/file_write not configured for this agent/);

    const read = verdict(scoped, 'fs_read', '/tmp/whatever.txt');
    expect(read.allowed).toBe(false);
    expect(read.reason ?? '').toMatch(/file_read not configured for this agent/);
  });

  it('⚠ THE SECURITY CLAUSE — a file literally named `n` is NOT writable', () => {
    const scoped = withArtifactPaths(denyAll(), AGENT);
    for (const p of ['/n', '/o', '/e', '/tmp/n']) {
      expect(verdict(scoped, 'fs_write', p).allowed, `write ${p}`).toBe(false);
      expect(verdict(scoped, 'fs_read', p).allowed, `read ${p}`).toBe(false);
    }
  });

  it('NEGATIVE CONTROL — a real allowlist still projects its own rules', () => {
    const rules = projectManifestToRules(
      withArtifactPaths({ ...PRIMARY_AGENT_PERMISSIONS, file_write: ['/tmp/**'] }, AGENT),
    );
    const writes = rules
      .filter((r) => r.effectKind === 'fs_write' && r.mode === 'allow')
      .map((r) => r.pattern);
    expect(writes).toContain('/tmp/**');
    expect(writes).toContain(artifactPathFor(AGENT));
  });
});

// 'none' and [] both grant nothing, so the subset rule must answer them identically.
describe('C — the two spellings of "grants nothing" behave identically', () => {
  const EMPTY_SPELLINGS: Array<['none' | never[], string]> = [
    ['none', "the scalar 'none'"],
    [[], 'the empty list'],
  ];

  it('⚠ the broker grants nothing for EITHER spelling — this is why they must agree', () => {
    for (const [value, label] of EMPTY_SPELLINGS) {
      const m = { ...PRIMARY_AGENT_PERMISSIONS, file_read: value, file_write: value } as PermissionManifest;
      const v = verdict(m, 'fs_write', '/tmp/anything.txt');
      expect(v.allowed, `${label} must grant no write`).toBe(false);
      const r = verdict(m, 'fs_read', '/tmp/anything.txt');
      expect(r.allowed, `${label} must grant no read`).toBe(false);
    }
  });

  it('⚠ a child that asks for NOTHING is inside a deny-all parent, however it spells it', () => {
    for (const [value, label] of EMPTY_SPELLINGS) {
      const resolved = resolveChildScope({ file_write: value, file_read: value }, denyAll(), 'grandchild');
      expect(resolved.ok, `${label} inside a deny-all parent must be allowed`).toBe(true);
      expect(scopeExcesses({ file_write: value, file_read: value }, denyAll()))
        .toEqual([]);
    }
  });

  it('⚠ and inside a BOUNDED parent too — the empty list is not a request for the parent\'s paths', () => {
    const bounded = { ...PRIMARY_AGENT_PERMISSIONS, file_write: ['/tmp/**'] } as PermissionManifest;
    for (const [value, label] of EMPTY_SPELLINGS) {
      expect(scopeExcesses({ file_write: value }, bounded), label).toEqual([]);
    }
  });

  it('⚠ THE OTHER DIRECTION: what must stay refused is still refused', () => {
    expect(resolveChildScope({ file_write: ['/tmp/**'] }, denyAll(), 'g1').ok).toBe(false);
    expect(resolveChildScope({ file_write: '*' }, denyAll(), 'g2').ok).toBe(false);
    expect(scopeExcesses({ file_write: ['/tmp/**'] }, denyAll()).join('|')).toMatch(/^file_write:/);
    expect(scopeExcesses({ file_write: '*' }, denyAll()).join('|')).toMatch(/^file_write:/);

    const bounded = { ...PRIMARY_AGENT_PERMISSIONS, file_write: ['/tmp/**'] } as PermissionManifest;
    expect(scopeExcesses({ file_write: ['/etc/**'] }, bounded).join('|')).toMatch(/^file_write:/);
  });

  it('the same unification holds for network domains, which had the identical divergence', () => {
    const denyNet = { ...PRIMARY_AGENT_PERMISSIONS, network_domains: 'none' } as PermissionManifest;
    expect(scopeExcesses({ network_domains: 'none' }, denyNet)).toEqual([]);
    expect(scopeExcesses({ network_domains: [] }, denyNet)).toEqual([]);
    expect(scopeExcesses({ network_domains: ['evil.test'] }, denyNet).join('|')).toMatch(/^network_domains:/);
  });
});
