// The Mac's sign-in, entered once, is kept sealed, and the bridge signs in with it: a viewer logged in to the Dojo gets the desktop with
// nothing typed. The stand-in Mac speaks Apple's sign-in and knows one account.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const mac = vi.hoisted(() => ({ port: 0 }));
vi.mock('node:net', async (orig) => {
  const { default: net } = await orig<{ default: typeof import('node:net') }>();
  return { default: { ...net, connect: () => net.connect(mac.port, '127.0.0.1') } };
});
const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, getDbPath: () => ':memory:' }));

import net from 'node:net';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../../config/loader.js';
import { setConfigValue } from '../../config/config-value.js';
import { runMigrations } from '../../db/migrations.js';
import { screenShareRouter } from '../../gateway/routes/screen-share.js';
import { dojoDir } from '../../home.js';
import { createVncBridge } from '../bridge.js';
import { macAccount, macSignIn } from '../manager.js';

const USER = 'casey-example', PASSWORD = 'Right-Horsé-7';
const VERSION = Buffer.from('RFB 003.889\n'), REPLY = Buffer.from('RFB 003.008\n'), PICTURE = Buffer.alloc(5000, 9);
const full = (b: Buffer) => Buffer.concat([Buffer.alloc(128 - b.length), b]);

/** The stand-in: what each connection chose, the accounts it was given, and what it heard once a viewer was in. */
let server: net.Server, chosen: number[], accounts: string[], heard: Buffer[];
let offers: number[], hangsUp: boolean;
beforeEach(async () => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  setConfigValue('screen_share_enabled', 'true');
  chosen = []; accounts = []; heard = []; offers = [30, 33, 36, 35, 2]; hangsUp = false;
  server = net.createServer(line => {
    const dh = crypto.createDiffieHellmanGroup('modp2');
    let got = Buffer.alloc(0), step = 0;
    const need = [12, 1, 256, 1];
    line.on('error', () => { /* cut off */ });
    line.on('data', d => {
      got = Buffer.concat([got, d]);
      while (step < need.length && got.length >= need[step]) {
        const part = got.subarray(0, need[step]);
        got = got.subarray(need[step]);
        step++;
        if (step === 1) line.write(Buffer.from([offers.length, ...offers]));
        if (step === 2) {
          chosen.push(part[0]);
          if (part[0] !== 30) { step = need.length; line.write(Buffer.alloc(16, 7)); continue; }
          dh.generateKeys();
          const key = Buffer.concat([Buffer.from([0, 2, 0, 128]), full(dh.getPrime()), full(dh.getPublicKey())]);
          line.write(key.subarray(0, 100));   // in pieces, as a network may bring it
          setTimeout(() => line.write(key.subarray(100)), 5);
        }
        if (step === 3) {
          const secret = crypto.createHash('md5').update(full(dh.computeSecret(part.subarray(128)))).digest();
          const plain = crypto.createDecipheriv('aes-128-ecb', secret, null).setAutoPadding(false).update(part.subarray(0, 128));
          const text = (at: number) => plain.subarray(at, plain.indexOf(0, at)).toString();
          accounts.push(`${text(0)}/${text(64)}`);
          if (accounts.at(-1) === `${USER}/${PASSWORD}`) line.write(Buffer.alloc(4));
          else if (hangsUp) line.end();
          else line.end(Buffer.from([0, 0, 0, 1, 0, 0, 0, 6, ...Buffer.from('denied')]));
        }
        if (step === 4) line.write(PICTURE);
      }
      if (step === need.length && got.length) { heard.push(got); got = Buffer.alloc(0); }
    });
    line.write(VERSION);
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  mac.port = (server.address() as AddressInfo).port;
});
afterEach(() => { server.close(); mockDb.current?.close(); });

const save = (username: string, password: string) => screenShareRouter.request('/mac-account', { method: 'POST', body: JSON.stringify({ username, password }) });
const login = () => jwt.sign({ userId: 'admin' }, getJwtSecret());
function view(token: string | null = login()) {
  const ws = { sent: [] as Buffer[], send(d: Uint8Array) { this.sent.push(Buffer.from(d)); }, close: vi.fn() };
  const bridge = createVncBridge(token);
  bridge.open(ws as never);
  const seen = () => Buffer.concat(ws.sent).subarray(12);
  const until = (length: number) => vi.waitFor(() => expect(seen().length).toBeGreaterThanOrEqual(length));
  return { ws, bridge, seen, until, answerVersion: async () => { await vi.waitFor(() => expect(ws.sent.length).toBe(1)); bridge.message(REPLY); } };
}
const logText = async (after: string) => {
  const file = path.join(dojoDir('logs'), 'dojo.log');
  await vi.waitFor(() => expect(fs.readFileSync(file, 'utf8')).toContain(after), 5000);
  return fs.readFileSync(file, 'utf8');
};

it('shows the desktop with nothing typed, for each view, and the account stands nowhere in plain form', async () => {
  const answers = [await (await save(USER, PASSWORD)).text()];
  for (let n = 0; n < 2; n++) {
    const v = view();
    await v.answerVersion();
    await v.until(6);
    expect([...v.seen()]).toEqual([1, 1, 0, 0, 0, 0]);
    v.bridge.message(Buffer.from([1]));   // the viewer's choice, which is not for the Mac
    v.bridge.message(Buffer.from([1]));   // its opening
    await v.until(6 + PICTURE.length);
    expect(v.seen().subarray(6)).toEqual(PICTURE);
    const key = Buffer.from([4, 0, 0, 0, 0, 0, 0, 65]);
    v.bridge.message(key);
    await vi.waitFor(() => expect(Buffer.concat(heard)).toEqual(Buffer.concat(Array(n + 1).fill(key))));
    v.bridge.close();
  }
  expect(accounts).toEqual([`${USER}/${PASSWORD}`, `${USER}/${PASSWORD}`]);

  for (const route of ['/mac-account', '/vnc-password']) answers.push(await (await screenShareRouter.request(route)).text());
  expect(answers[2]).toContain('"macSignIn":"saved"');
  const rows = mockDb.current!.prepare("SELECT value FROM config WHERE key = 'screen_share_mac_password'").all() as { value: string }[];
  expect(rows[0].value).toMatch(/^dojo\.v1\./);
  const everywhere = [await logText('signed in to the Mac'), ...answers, mockDb.current!.serialize().toString('latin1'), mockDb.current!.serialize().toString('utf8')].join('\n');
  for (const secret of [USER, PASSWORD, 'Right-Hors', Buffer.from(PASSWORD).toString('base64'), Buffer.from(PASSWORD).toString('hex')]) expect(everywhere).not.toContain(secret);
  expect(mockDb.current!.prepare('SELECT count(*) AS n FROM agent_credentials').get()).toEqual({ n: 0 });
});

it('a Mac that refuses the saved account is asked once: the view says so, the next one takes the old way, a new entry is tried again', async () => {
  await save(USER, 'Old-Horse-1');
  const first = view();
  await first.answerVersion();
  await first.until(20);
  expect([...first.seen().subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  expect(first.seen()[4]).toBe(first.seen().length - 5);
  expect(first.seen().subarray(5).toString()).toMatch(/^The Mac refused the saved sign-in\. Enter it again in Settings, Security\. /);
  first.bridge.close();
  expect(macSignIn()).toBe('refused');
  expect(macAccount()).toBeNull();

  const second = view();
  await second.answerVersion();
  await second.until(2);
  expect([...second.seen()]).toEqual([1, 2]);
  second.bridge.close();
  expect(accounts).toEqual([`${USER}/Old-Horse-1`]);
  expect(await logText('refused the saved sign-in')).not.toContain('Old-Horse-1');

  await save(USER, PASSWORD);
  const third = view();
  await third.answerVersion();
  await third.until(6);
  expect(macSignIn()).toBe('saved');
  third.bridge.close();
});

it.each([
  ['nothing is saved', false, [30, 33, 36, 35, 2]],
  ['the Mac offers no sign-in for a user', true, [2]],
])('when %s, the screen-sharing password goes through byte for byte', async (_name, saved, ways) => {
  offers = ways;
  if (saved) await save(USER, PASSWORD);
  const v = view();
  await v.answerVersion();
  await v.until(2);
  v.bridge.message(Buffer.from([2]));
  await v.until(18);
  expect(v.seen()).toEqual(Buffer.concat([Buffer.from([1, 2]), Buffer.alloc(16, 7)]));
  v.bridge.message(Buffer.alloc(16, 5));
  await vi.waitFor(() => expect(Buffer.concat(heard)).toEqual(Buffer.alloc(16, 5)));
  expect(chosen).toEqual([2]);
  expect(accounts).toEqual([]);
  v.bridge.close();
});

it.each([['no login', () => null], ['a login that is not this Dojo\'s', () => jwt.sign({ userId: 'admin' }, 'another secret')]])('a viewer with %s is turned away before the Mac hears of it', async (_name, token) => {
  await save(USER, PASSWORD);
  const reached = vi.fn();
  server.on('connection', reached);
  const v = view(token());
  expect(v.ws.close).toHaveBeenCalledWith(1008, 'Authentication required');
  await new Promise(resolve => { setTimeout(resolve, 50); });
  expect(reached).not.toHaveBeenCalled();
  expect(v.ws.sent).toEqual([]);
});

it('a Mac that hangs up without an answer has refused nothing: the sign-in stays saved', async () => {
  hangsUp = true;
  await save(USER, 'Old-Horse-1');
  const v = view();
  await v.answerVersion();
  await vi.waitFor(() => expect(v.ws.close).toHaveBeenCalled());
  expect(v.seen()).toEqual(Buffer.alloc(0));
  expect(macSignIn()).toBe('saved');
});

it('a new entry or Remove ends the views of the old one', async () => {
  await save(USER, PASSWORD);
  for (const change of [() => save(USER, PASSWORD), () => screenShareRouter.request('/mac-account', { method: 'DELETE' })]) {
    const v = view();
    await v.answerVersion();
    await v.until(6);
    expect(v.ws.close).not.toHaveBeenCalled();
    await change();
    expect(v.ws.close).toHaveBeenCalledWith(1008, "The Mac's sign-in was changed");
  }
});

it('removing it forgets it, and a half-filled or too long entry is refused', async () => {
  await save(USER, PASSWORD);
  await screenShareRouter.request('/mac-account', { method: 'DELETE' });
  expect(macSignIn()).toBe('none');
  for (const [name, word] of [[' ', 'x'], [USER, ''], [USER, 'é'.repeat(32)]]) expect((await save(name, word)).status).toBe(400);
  expect(macSignIn()).toBe('none');
});
