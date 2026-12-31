// A stop that arrives while the server is still starting runs the one shutdown: gateway and database closed.

import { describe, it, expect, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

const { HOME, fake, start } = await vi.hoisted(async () => {
  const HOME = `${process.env.DOJO_TEST_HOME_ROOT || (await import('node:os')).tmpdir()}/dojo-early-stop-${process.pid}`;
  let reached: () => void = () => {};
  const held = new Promise<void>((resolve) => { reached = resolve; });
  return { HOME, fake: { closed: false }, start: { held, reached: (): void => reached() } };
});

vi.mock('../home.js', () => ({
  homeDir: (): string => HOME,
  dojoDir: (...segs: string[]): string => path.join(HOME, '.dojo', ...segs),
}));
// No port and no child processes; everything else is the real start.
vi.mock('@hono/node-server', () => ({
  serve: (_options: unknown, listening: (info: { port: number }) => void) => {
    const server = Object.assign(new EventEmitter(), {
      closeIdleConnections: (): void => {},
      close: (done: () => void): void => { fake.closed = true; done(); },
    });
    queueMicrotask(() => listening({ port: 0 }));
    return server;
  },
}));
vi.mock('../services/keep-awake.js', () => ({ keepMacAwake: (): void => {} }));
vi.mock('../services/ensure-system-deps.js', () => ({ ensureSystemDeps: async (): Promise<void> => {} }));
vi.mock('../services/watchdog-refresh.js', () => ({ refreshBundledWatchdog: async () => ({ refreshed: false }) }));
// The start step after the migrations never ends: the server is still starting when the stop arrives.
vi.mock('../agent/effects/transcode.js', () => ({
  sweepRecordings: (): Promise<void> => { start.reached(); return new Promise<void>(() => {}); },
}));

const signals = ['SIGTERM', 'SIGINT'] as const;
const others = signals.map((s) => process.listeners(s) as NodeJS.SignalsListener[]);
signals.forEach((s) => process.removeAllListeners(s));
const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as unknown as typeof process.exit);

afterAll(() => {
  signals.forEach((s, i) => {
    process.removeAllListeners(s);
    for (const l of others[i]) process.on(s, l);
  });
  exit.mockRestore();
  fs.rmSync(HOME, { recursive: true, force: true });
});

describe('a stop during start-up', () => {
  it('closes the gateway and the database, then ends the process', async () => {
    await import('../index.js');
    await start.held;
    const wal = path.join(HOME, '.dojo', 'data', 'dojo.db-wal');
    expect(fs.existsSync(wal)).toBe(true);

    process.emit('SIGTERM');

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(fake.closed).toBe(true);
    expect(fs.existsSync(wal), 'the database was closed').toBe(false);
  }, 60_000);
});
