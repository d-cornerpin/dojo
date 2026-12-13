// The screen-sharing status says whether a restart would stop at the login window (FileVault on, or no
// automatic login), so a remote restart does not leave the Mac unreachable without warning.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));

type Answer = { err: Error | null; out: string; errOut?: string };
const mac = vi.hoisted(() => ({ fdesetup: null as unknown as Answer, autoLogin: null as unknown as Answer }));
vi.mock('node:child_process', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  execFileSync: () => { throw new Error('a blocking call was made'); },
  execFile: (_cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, out: string, errOut: string) => void) => {
    const a = args.includes('isactive') ? mac.fdesetup : args.includes('autoLoginUser') ? mac.autoLogin : null;
    if (!a) throw new Error(`unexpected command: ${args.join(' ')}`);
    setImmediate(() => cb(a.err, a.out, a.errOut ?? ''));
  },
}));
vi.mock('node:net', async () => {
  const { EventEmitter } = await import('node:events');
  class Socket extends EventEmitter {
    setTimeout(): void {}
    destroy(): void {}
    connect(): void { setImmediate(() => this.emit('error', new Error('refused'))); }
  }
  return { default: { Socket }, Socket };
});

import { runMigrations } from '../../db/migrations.js';
import { getStatus } from '../manager.js';

const exit1 = (): Error => Object.assign(new Error('Command failed'), { code: 1 });
const VAULT_ON: Answer = { err: null, out: 'true\n' };
const VAULT_OFF: Answer = { err: exit1(), out: 'false\n' };
const NO_AUTO_LOGIN: Answer = {
  err: exit1(), out: '',
  errOut: 'The domain/default pair of (/Library/Preferences/com.apple.loginwindow, autoLoginUser) does not exist\n',
};
const AUTO_LOGIN: Answer = { err: null, out: 'someone\n' };

describe('the screen-sharing status and a restart', () => {
  beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); });
  afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

  it('FileVault on: a restart strands the Mac', async () => {
    mac.fdesetup = VAULT_ON; mac.autoLogin = AUTO_LOGIN;
    expect((await getStatus()).restartStrands).toBe(true);
  });

  it('FileVault off and no automatic-login user: a restart strands the Mac', async () => {
    mac.fdesetup = VAULT_OFF; mac.autoLogin = NO_AUTO_LOGIN;
    expect((await getStatus()).restartStrands).toBe(true);
  });

  it('FileVault off and an automatic-login user: a restart logs in by itself', async () => {
    mac.fdesetup = VAULT_OFF; mac.autoLogin = AUTO_LOGIN;
    expect((await getStatus()).restartStrands).toBe(false);
  });

  it('fdesetup failing to run: it cannot be told', async () => {
    mac.fdesetup = { err: Object.assign(new Error('spawn fdesetup ENOENT'), { code: 'ENOENT' }), out: '' };
    mac.autoLogin = AUTO_LOGIN;
    expect((await getStatus()).restartStrands).toBeNull();
  });
});
