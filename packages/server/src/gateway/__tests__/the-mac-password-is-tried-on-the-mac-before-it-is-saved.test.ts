// Saving the login `mac` through the routes asks sudo first. A stand-in answers as sudo does: the real one never runs.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';

const mockDb: { current: Database.Database | null } = { current: null };
const KEY = crypto.randomBytes(32).toString('hex');

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => mockDb.current!,
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-mac-password-check-test', 'dojo.db'),
  };
});

vi.mock('../../config/loader.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../config/loader.js')>();
  return { ...actual, getCredentialMasterKey: () => Buffer.from(KEY, 'hex') };
});

const mac = vi.hoisted(() => ({
  noPassword: false,
  touchId: false,
  answer: 'right' as 'right' | 'wrong' | 'not-allowed' | 'silent',
  calls: [] as { file: string; args: string[]; env: unknown; stdin: string }[],
}));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: (file: string, args: string[], opts: { env: unknown }, done: (err: Error | null, out: string, errOut: string) => void) => {
    const call = { file, args, env: opts.env, stdin: '' };
    mac.calls.push(call);
    const reply = (said: string | null) => queueMicrotask(() => done(said === null ? null : new Error('exit 1'), '', said ?? ''));
    return {
      stdin: {
        on: () => {},
        end: (input: string) => {
          call.stdin = input;
          if (args.includes('-n')) return reply(mac.noPassword ? null : 'sudo: a password is required\n');
          if (mac.answer === 'silent') return reply('');
          if (mac.answer === 'wrong') return reply('Sorry, try again.\nsudo: no password was provided\nsudo: 1 incorrect password attempt\n');
          return reply(mac.answer === 'right' ? null : 'someone is not in the sudoers file.\n');
        },
      },
    };
  },
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const readFileSync = ((file: Parameters<typeof actual.readFileSync>[0], options?: Parameters<typeof actual.readFileSync>[1]) =>
    String(file).startsWith('/etc/pam.d/')
      ? (mac.touchId ? 'auth       sufficient     pam_tid.so\n' : '#auth sufficient pam_tid.so\n')
      : actual.readFileSync(file, options)) as typeof actual.readFileSync;
  return { ...actual, default: { ...actual, readFileSync }, readFileSync };
});

import { runMigrations } from '../../db/migrations.js';
import { getCredentialByService } from '../../credentials/store.js';
import { credentialsRouter } from '../routes/credentials.js';

const OLD = 'pw-old';
const TYPED = 'pw-typed';

const send = (method: string, path: string, body: unknown) =>
  credentialsRouter.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const create = (password: string) => send('POST', '/', { service_name: 'mac', credentials: { password } });
const stored = () => getCredentialByService('mac', null)?.credentials ?? null;

type Answer = { ok: boolean; error?: string; data?: { id: string; works?: boolean; unchecked?: string } };
const read = async (res: Response): Promise<Answer> => {
  const text = await res.text();
  expect(text).not.toContain(TYPED);
  return JSON.parse(text) as Answer;
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  Object.assign(mac, { noPassword: false, touchId: false, answer: 'right', calls: [] });
});

describe('the mac password is tried on the Mac before it is saved', () => {
  it('a right one is saved and known to work, and goes to sudo on standard input only', async () => {
    expect((await read(await create(TYPED))).data?.works).toBe(true);
    expect(stored()).toEqual({ password: TYPED });
    expect(mac.calls.map((c) => [c.file, ...c.args])).toEqual([
      ['/usr/bin/sudo', '-k', '-n', '-v'],
      ['/usr/bin/sudo', '-k', '-S', '-p', '', '-v'],
    ]);
    expect(mac.calls[1].stdin).toBe(`${TYPED}\n`);
    expect(JSON.stringify(mac.calls.map((c) => [c.args, c.env]))).not.toContain(TYPED);
  });

  it.each([
    ['wrong', "That isn't this Mac's password."],
    ['not-allowed', 'This Mac user is not allowed to use sudo, so nothing was saved.'],
    ['silent', 'The Mac did not answer the password check, so nothing was saved.'],
  ] as const)('a %s answer stores nothing and says so, after one try', async (answer, sentence) => {
    mac.answer = answer;
    const res = await create(TYPED);
    expect(res.status).toBe(400);
    expect((await read(res)).error).toBe(sentence);
    expect(stored()).toBeNull();
    expect(mac.calls.filter((c) => c.stdin)).toHaveLength(1);
  });

  it('a wrong one leaves the older saved password in place', async () => {
    const id = (await read(await create(OLD))).data!.id;
    mac.answer = 'wrong';
    const res = await send('PATCH', `/${id}`, { credentials: { password: TYPED } });
    expect(res.status).toBe(400);
    await read(res);
    expect(stored()).toEqual({ password: OLD });
    mac.answer = 'right';
    expect((await read(await send('PATCH', `/${id}`, { credentials: { password: TYPED } }))).data?.works).toBe(true);
    expect(stored()).toEqual({ password: TYPED });
  });

  it.each([
    ['touchId', "Saved. This Mac can't check it, because sudo uses Touch ID here."],
    ['noPassword', "Saved. This Mac can't check it, because sudo asks for no password here."],
  ] as const)('a Mac that cannot check (%s) is never sent the password, and the answer says so', async (kind, line) => {
    mac[kind] = true;
    const { data } = await read(await create(TYPED));
    expect(data?.unchecked).toBe(line);
    expect(data?.works).toBeUndefined();
    expect(stored()).toEqual({ password: TYPED });
    expect(mac.calls.filter((c) => c.stdin)).toEqual([]);
  });

  it('other logins never reach sudo', async () => {
    await send('POST', '/', { service_name: 'example', credentials: { password: TYPED } });
    expect(mac.calls).toEqual([]);
  });
});
