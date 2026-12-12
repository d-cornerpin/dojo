// The Dojo's outside address never ends in a slash: a saved tunnel address may carry one, and every
// link built from the address would otherwise join into "host//api/...".

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const H = vi.hoisted(() => ({
  children: [] as unknown[],
  seq: 0,
  home: '',
}));

vi.mock('node:child_process', async (orig) => {
  const { EventEmitter } = await import('node:events');
  const real = await orig<typeof import('node:child_process')>();
  const makeChild = (): unknown => {
    const c: any = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stderr = new EventEmitter();
    c.pid = 4242 + H.seq++;
    c.exitCode = null;
    c.signalCode = null;
    c.kill = vi.fn();
    H.children.push(c);
    return c;
  };
  return {
    ...real,
    spawn: vi.fn(() => makeChild()),
    execSync: vi.fn(() => ''),
  };
});
vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../imessage-bridge.js', () => ({ sendAlert: vi.fn() }));
vi.mock('../../config/loader.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getProviderCredential: () => 'tok',
  setProviderCredential: vi.fn(),
}));
vi.mock('../../home.js', async () => {
  const osm = await import('node:os');
  const p = await import('node:path');
  H.home = p.join(osm.tmpdir(), `dojo-outside-base-${process.pid}`);
  return { homeDir: () => H.home };
});

import * as tunnel from '../tunnel.js';
import { freshDoneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { runMigrations } from '../../db/migrations.js';
import { setConfigValue } from '../../config/config-value.js';

interface FakeChild {
  pid: number;
  kill: ReturnType<typeof vi.fn>;
  stdout: { emit: (ev: string, d: Buffer) => void };
  stderr: { emit: (ev: string, d: Buffer) => void };
  emit: (ev: string, ...a: unknown[]) => void;
}

const child = (n: number): FakeChild => H.children[n] as FakeChild;
const pidfile = (): string => path.join(H.home, '.dojo', 'tunnel.pid');

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllTimers();
  H.children.length = 0;
  H.seq = 0;
  freshDoneDb();
  runMigrations();
  fs.mkdirSync(path.join(H.home, '.dojo'), { recursive: true });
});

afterEach(() => {
  tunnel.stopTunnel();
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.clearAllTimers();
  vi.useRealTimers();
});

afterAll(() => {
  if (H.home) fs.rmSync(H.home, { recursive: true, force: true });
});

describe('the outside address never ends in a slash', () => {
  it('is the saved tunnel address without its trailing slash while the tunnel runs', () => {
    // Written straight to the row, as an older saved address with its slash would be.
    setConfigValue('tunnel_enabled', 'true');
    setConfigValue('tunnel_mode', 'named');
    setConfigValue('tunnel_named_url', 'https://dojo.example.com/');
    expect(tunnel.startTunnel('named', 3000).ok).toBe(true);
    expect(tunnel.outsideBase()).toBeNull();

    child(0).stderr.emit('data', Buffer.from('Registered tunnel connection\n'));
    expect(tunnel.outsideBase()).toBe('https://dojo.example.com');

    tunnel.stopTunnel();
    expect(tunnel.outsideBase()).toBeNull();
    expect(fs.existsSync(pidfile())).toBe(false);
  });
});