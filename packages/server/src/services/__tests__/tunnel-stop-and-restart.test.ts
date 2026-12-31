// ════════════════════════════════════════════════════════════════════════════════════════
// STOP TUNNEL ESCALATION AND STALE EXIT.
//
// THE MEASURED DEFECTS. `stopTunnel` cleared the module's `tunnelProcess` handle the instant it
// SIGTERMed the child, so the 5s SIGKILL escalation it armed — which re-reads `tunnelProcess` to
// decide who to kill — never fired for the child it stopped, and if the owner restarted inside the
// 5s window the stale timer SIGKILLed the NEW tunnel. Separately, the `exit`/`error` handlers never
// asked whether the exiting child was still the current one: a late `exit` from a stopped-and-
// replaced child overwrote the new tunnel's status/pidfile/handle, and the delayed restart
// fired even though the tunnel had been stopped during the 2s window.
//
// Every child here is an `EventEmitter` stand-in; no real cloudflared is ever spawned.
// ════════════════════════════════════════════════════════════════════════════════════════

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
  H.home = p.join(osm.tmpdir(), `dojo-tunnel-stop-${process.pid}`);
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

const URL = 'https://dojo-123.trycloudflare.com';
const pidfile = (): string => path.join(H.home, '.dojo', 'tunnel.pid');
const child = (n: number): FakeChild => H.children[n] as FakeChild;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllTimers();
  H.children.length = 0;
  H.seq = 0;
  freshDoneDb();
  runMigrations();
  // `writeTunnelPidfile` writes into ~/.dojo; the logger only creates it lazily on
  // flush, so the dir is made here rather than hoped for.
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

describe('stopTunnel escalation and stale-exit handling', () => {
  it('stopTunnel escalates SIGKILL on the child it stopped, even though the module handle is cleared at once', () => {
    expect(tunnel.startTunnel('quick').ok).toBe(true);
    const first = child(0);
    tunnel.stopTunnel();
    expect(first.kill).toHaveBeenCalledWith('SIGTERM');
    // The escalation lands on THAT child, not on whatever `tunnelProcess` points at now.
    vi.advanceTimersByTime(5000);
    expect(first.kill.mock.calls.map((c) => c[0])).toContain('SIGKILL');
  });

  it("a tunnel restarted within the 5s window is not SIGKILLed by the stopped child's stale timer", () => {
    tunnel.startTunnel('quick');
    const old = child(0);
    tunnel.stopTunnel();
    expect(tunnel.startTunnel('quick').ok).toBe(true);
    const fresh = child(1);
    vi.advanceTimersByTime(5000);
    // The old child's own timer kills only the old child.
    expect(old.kill.mock.calls.map((c) => c[0])).toContain('SIGKILL');
    expect(fresh.kill).not.toHaveBeenCalledWith('SIGKILL');
  });

  it('the SIGKILL timer is cancelled when the stopped child exits first', () => {
    tunnel.startTunnel('quick');
    const first = child(0);
    tunnel.stopTunnel();
    vi.advanceTimersByTime(1000);
    first.emit('exit', null);
    vi.advanceTimersByTime(5000);
    expect(first.kill.mock.calls.map((c) => c[0])).toEqual(['SIGTERM']);
  });

  it("a late exit from a stopped-and-replaced child leaves the new tunnel's state alone", () => {
    tunnel.startTunnel('quick');
    const old = child(0);
    tunnel.stopTunnel();
    tunnel.startTunnel('quick');
    const fresh = child(1);
    fresh.stderr.emit('data', Buffer.from(`${URL}\n`));
    expect(tunnel.getTunnelStatus().status).toBe('active');
    // The replaced child exits long after the swap.
    old.emit('exit', 0);
    // Nothing the new tunnel owns is touched: status, URL, pidfile, handle.
    const st = tunnel.getTunnelStatus();
    expect(st.status).toBe('active');
    expect(st.url).toBe(URL);
    expect(fs.existsSync(pidfile())).toBe(true);
    expect(fresh.kill).not.toHaveBeenCalled();
  });

  it("a waiting restart does not fire when the tunnel is stopped inside its wait", () => {
    tunnel.startTunnel('quick');
    const first = child(0);
    first.stderr.emit('data', Buffer.from(`${URL}\n`));
    expect(tunnel.getTunnelStatus().status).toBe('active');
    // The tunnel crashes; the exit handler arms a delayed restart…
    first.emit('exit', 1);
    // …but the owner stops it inside the window.
    tunnel.stopTunnel();
    vi.advanceTimersByTime(2000);
    expect(H.children.length).toBe(1);
  });

  it('a waiting restart still fires when the tunnel was not stopped (control)', () => {
    tunnel.startTunnel('quick');
    const first = child(0);
    first.stderr.emit('data', Buffer.from(`${URL}\n`));
    expect(tunnel.getTunnelStatus().status).toBe('active');
    first.emit('exit', 1);
    vi.advanceTimersByTime(2000);
    expect(H.children.length).toBe(2);
  });
});

describe('a stop before any tunnel was started', () => {
  it('keeps the record of a left-over tunnel, which the next start needs to end it', () => {
    fs.writeFileSync(pidfile(), JSON.stringify({ pid: 4242, port: 3001, startedAt: 1 }));
    tunnel.stopTunnel();
    expect(fs.existsSync(pidfile())).toBe(true);
    fs.rmSync(pidfile());
  });
});

describe('a named tunnel that exits', () => {
  it('is started again by itself, further apart each time, then every two minutes', () => {
    expect(tunnel.startTunnel('named').ok).toBe(true);
    child(0).emit('exit', 1);
    expect(tunnel.getTunnelStatus().error).toContain('trying again in 2 seconds');
    vi.advanceTimersByTime(2000);
    expect(H.children.length).toBe(2);
    for (const wait of [10_000, 30_000, 60_000, 120_000]) {
      child(H.children.length - 1).emit('exit', 1);
      vi.advanceTimersByTime(wait);
    }
    expect(H.children.length).toBe(6);
    child(5).emit('exit', 1);
    expect(tunnel.getTunnelStatus()).toMatchObject({ status: 'error', error: expect.stringContaining('trying again in 120 seconds') });
    vi.advanceTimersByTime(120_000);
    expect(H.children.length).toBe(7);
  });

  it('begins the waits again once it has been up', () => {
    tunnel.startTunnel('named');
    child(0).emit('exit', 1);
    vi.advanceTimersByTime(2000);
    child(1).emit('exit', 1);
    vi.advanceTimersByTime(10_000);
    child(2).stderr.emit('data', Buffer.from('Registered tunnel connection\n'));
    child(2).emit('exit', 0);
    expect(tunnel.getTunnelStatus().error).toContain('trying again in 2 seconds');
  });

  it('is not started again after the person starts a quick tunnel', () => {
    tunnel.startTunnel('named');
    child(0).emit('exit', 1);
    expect(tunnel.startTunnel('quick').ok).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(H.children.length, 'the waiting named retry did not run').toBe(2);
  });

  it('a new token starts it at once in place of the waiting retry; a new public URL leaves the retry to run', () => {
    setConfigValue('tunnel_enabled', 'true'); setConfigValue('tunnel_mode', 'named');
    tunnel.startTunnel('named');
    child(0).emit('exit', 1);
    tunnel.setNamedTunnelUrl('https://dojo.example.com');
    vi.advanceTimersByTime(2000);
    expect(H.children.length, 'the retry ran').toBe(2);

    child(1).emit('exit', 1);
    tunnel.setTunnelToken('tok-2');
    expect(H.children.length, 'started with the new token').toBe(3);
    expect(tunnel.getTunnelStatus()).toMatchObject({ status: 'starting', error: null });
    vi.advanceTimersByTime(10_000);
    expect(H.children.length, 'the old retry did not also run').toBe(3);
  });

  it('is not started again once the tunnel is stopped', () => {
    tunnel.startTunnel('named');
    child(0).emit('exit', 1);
    tunnel.stopTunnel();
    vi.advanceTimersByTime(2000);
    expect(H.children.length).toBe(1);
  });
});

describe('a tunnel that is down for any other reason than a stop', () => {
  const throttleFile = (): string => path.join(H.home, '.dojo', 'tunnel-backoff.json');
  afterEach(() => { fs.rmSync(throttleFile(), { force: true }); });

  it('says why when its start takes too long, and is started again', () => {
    tunnel.startTunnel('quick');
    vi.advanceTimersByTime(30_000);
    expect(child(0).kill).toHaveBeenCalledWith('SIGTERM');
    expect(tunnel.getTunnelStatus()).toMatchObject({ status: 'error', error: expect.stringContaining('went silent') });
    vi.advanceTimersByTime(2000);
    expect(H.children.length).toBe(2);
  });

  it('a throttled quick tunnel is started again after the throttle window', () => {
    tunnel.startTunnel('quick');
    child(0).stderr.emit('data', Buffer.from('429 Too Many Requests\n'));
    child(0).emit('exit', 1);
    vi.advanceTimersByTime(119_000);
    expect(H.children.length).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(H.children.length).toBe(2);
  });

  it('a boot inside the throttle window starts it when the window ends', () => {
    fs.writeFileSync(throttleFile(), JSON.stringify({ lastFailAt: Date.now(), consecutiveFails: 1 }));
    setConfigValue('tunnel_enabled', 'true'); setConfigValue('tunnel_mode', 'quick');
    tunnel.autoStartTunnel();
    expect(H.children.length).toBe(0);
    vi.advanceTimersByTime(120_000);
    expect(H.children.length).toBe(1);
  });
});

describe('a quick tunnel that cannot reach the service', () => {
  it('does not take the address in the error line for its own', () => {
    tunnel.startTunnel('quick');
    child(0).stderr.emit('data', Buffer.from('failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp\n'));
    expect(tunnel.getTunnelStatus()).toMatchObject({ status: 'starting', url: null });
  });
});

describe('the outside address never ends in a slash', () => {
  // A saved address may carry a slash, and links built from it would join into "host//api/...".
  it('is the saved tunnel address without its trailing slash while the tunnel runs', () => {
    setConfigValue('tunnel_enabled', 'true');
    setConfigValue('tunnel_mode', 'named');
    setConfigValue('tunnel_named_url', 'https://dojo.example.com/');
    expect(tunnel.startTunnel('named').ok).toBe(true);
    expect(tunnel.outsideBase()).toBeNull();

    child(0).stderr.emit('data', Buffer.from('Registered tunnel connection\n'));
    expect(tunnel.outsideBase()).toBe('https://dojo.example.com');

    tunnel.stopTunnel();
    expect(tunnel.outsideBase()).toBeNull();
    expect(fs.existsSync(pidfile())).toBe(false);
  });
});
