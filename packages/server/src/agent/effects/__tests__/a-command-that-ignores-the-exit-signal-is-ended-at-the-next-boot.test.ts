// The exit hook asks each command to stop and keeps the record, so the next boot ends one that ignored it.
import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { endsWithTheStop, endToolboxGroups } from '../proc-tree.js';
import { reapLeftoverToolboxGroups } from '../toolbox-ledger.js';
import { dojoDir } from '../../../home.js';

const pids: number[] = [];
afterEach(() => { for (const p of pids.splice(0)) { try { process.kill(-p, 'SIGKILL'); } catch { /* gone */ } } });
const alive = (pgid: number): boolean => { try { process.kill(-pgid, 0); return true; } catch { return false; } };
const until = async (f: () => boolean): Promise<boolean> => {
  const end = Date.now() + 5_000;
  while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return f();
};
const start = (script: string): number => {
  const c = spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' });
  c.unref();
  pids.push(c.pid as number);
  endsWithTheStop('restart', c);
  return c.pid as number;
};
/** Both the trap and the sleep it protects are in place once the sleep is listed. */
const sleeping = (pgid: number): boolean => execFileSync('/bin/ps', ['-A', '-o', 'pgid=,command='], { encoding: 'utf8' })
  .split('\n').some((l) => l.trim().startsWith(`${pgid} `) && l.trim().endsWith('sleep 300'));

describe('a command that ignores the request to stop', () => {
  it.each([
    ['its own shell ignores it', "trap '' TERM; sleep 300"],
    ['only a child of its shell ignores it', "/bin/sh -c \"trap '' TERM; sleep 300\" & wait"],
  ])('is ended at the next boot: %s', async (_name, script) => {
    const g = start(script);
    expect(await until(() => sleeping(g))).toBe(true);
    endToolboxGroups();
    await new Promise((r) => setTimeout(r, 300));
    expect(alive(g)).toBe(true);
    reapLeftoverToolboxGroups({ dir: dojoDir('data'), graceMs: 100 });
    expect(await until(() => !alive(g))).toBe(true);
  });
});
