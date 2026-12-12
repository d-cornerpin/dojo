// The version of a file from before today's first change is kept under ~/.dojo/kept/ for seven days.
// The keeping module is driven here directly and through the facade entries the file tools write with.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('../../tools/__tests__/scratch-dojo.js');
const { home, run, blocked } = await scratchDojo('kept-versions', {
  'notes/plan.md': 'first text\n', 'notes/todo.md': 'a b c\n', 'notes/gone.md': 'gone soon\n', '.dojo/secrets.yaml': 'KEY: x\n',
});
const { keepBeforeChange, keptVersionLine, pruneKeptVersions } = await import('../kept-versions.js');
const { toolResultOf } = await import('../../tool-outcome.js');
const effectFs = await import('../fs.js');
const { mintCallCapability, attachCallCapability } = await import('../capability.js');
const { runWithToolCallId } = await import('../../turn-state.js');
type ResourceGrant = import('../capability.js').ResourceGrant;

const keptRoot = path.join(home, '.dojo', 'kept');
/** The local date `ago` days back, the same shape the module names its day folders with. */
const dayName = (ago: number): string => {
  const d = new Date();
  d.setDate(d.getDate() - ago);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};
const copyOf = (abs: string): string => path.join(keptRoot, dayName(0), abs);

/** One tool call's worth of authority: a minted capability live for the body, as the executor installs it. */
function inCall<T>(grants: ResourceGrant[], tool: string, body: () => T): Promise<T> {
  return runWithToolCallId(MAIN, 'call-kept', async () => {
    attachCallCapability(mintCallCapability({ agentId: MAIN, tool, callId: 'call-kept', grants }));
    return body();
  });
}

// Ahead of the direct-drive cases on purpose: plan.md changes once, and here that first
// change of the day must be the tool's own write, not a direct call below.
describe('the file tools keep the version they change', () => {
  it('file_write keeps the version the write replaces', async () => {
    const p = path.join(home, 'notes', 'plan.md');
    const result = await run(MAIN, 'file_write', { path: p, content: 'second text\n' });
    expect(blocked(result)).toBe(false);
    expect(fs.readFileSync(p, 'utf8')).toBe('second text\n');
    expect(fs.readFileSync(copyOf(p), 'utf8')).toBe('first text\n');
    const answer = toolResultOf(result).content;
    expect(answer).toContain(`is kept at ${keptRoot}${path.sep}${dayName(0)}${path.sep}`);
    expect(answer).toContain('To put it back');
  });

  it('file_patch keeps the version the patch replaces', async () => {
    const p = path.join(home, 'notes', 'todo.md');
    const result = await run(MAIN, 'file_patch', { path: p, patches: [{ search: 'b', replace: 'x' }] });
    expect(blocked(result)).toBe(false);
    expect(fs.readFileSync(p, 'utf8')).toBe('a x c\n');
    expect(fs.readFileSync(copyOf(p), 'utf8')).toBe('a b c\n');
    expect(toolResultOf(result).content.endsWith(keptVersionLine(p))).toBe(true);
  });

  it('a delete through the facade keeps the file it removes', async () => {
    const p = path.join(home, 'notes', 'gone.md');
    const grants: ResourceGrant[] = [
      { kind: 'fs_delete', at: 'tree', root: home },
      { kind: 'fs_delete', at: 'tree', root: fs.realpathSync(home) },
    ];
    await inCall(grants, 'shell', () => effectFs.unlinkSync(p));
    expect(fs.existsSync(p)).toBe(false);
    expect(fs.readFileSync(copyOf(p), 'utf8')).toBe('gone soon\n');
  });

  it('writing a new file keeps nothing', async () => {
    const p = path.join(home, 'fresh', 'new.md');
    const result = await run(MAIN, 'file_write', { path: p, content: 'all new\n' });
    expect(blocked(result)).toBe(false);
    expect(fs.readFileSync(p, 'utf8')).toBe('all new\n');
    expect(fs.existsSync(path.join(keptRoot, dayName(0), home, 'fresh'))).toBe(false);
    expect(toolResultOf(result).content).not.toContain('is kept at');
  });
});

describe('a changed file keeps its earlier version', () => {
  it('keeps the version from before the first change today and names it', () => {
    const p = path.join(home, 'notes', 'plan.md');
    keepBeforeChange({ path: p, real: p });
    expect(fs.readFileSync(copyOf(p), 'utf8')).toBe('first text\n');
    expect(keptVersionLine(p)).toContain(copyOf(p));
  });

  it('leaves the first copy unchanged for the rest of the day', () => {
    const p = path.join(home, 'notes', 'plan.md');
    fs.writeFileSync(p, 'second text\n');
    keepBeforeChange({ path: p, real: p });
    expect(fs.readFileSync(copyOf(p), 'utf8')).toBe('first text\n');
  });

  it('keeps nothing for the secrets file or a missing file', () => {
    const secret = path.join(home, '.dojo', 'secrets.yaml');
    keepBeforeChange({ path: secret, real: secret });
    expect(fs.existsSync(copyOf(secret))).toBe(false);
    const missing = path.join(home, 'notes', 'absent.md');
    keepBeforeChange({ path: missing, real: missing });
    expect(fs.existsSync(copyOf(missing))).toBe(false);
    expect(keptVersionLine(missing)).toBe('');
  });

  it('prunes day folders older than the seven days', () => {
    const old = path.join(keptRoot, dayName(8));
    const recent = path.join(keptRoot, dayName(6));
    fs.mkdirSync(old, { recursive: true });
    fs.mkdirSync(recent, { recursive: true });
    pruneKeptVersions();
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(recent)).toBe(true);
  });
});
