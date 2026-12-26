// A tunnel leads to the port the Dojo's page is on, at boot and by the switch in Settings alike: an installed Dojo
// serves the page on its own port, a Dojo run from source on the dev server's.
import { describe, it, expect, vi, afterEach, afterAll } from 'vitest';
import fs from 'node:fs';

const spawned: string[][] = [];
vi.mock('node:child_process', async (orig) => {
  const { EventEmitter } = await import('node:events');
  return {
    ...(await orig<typeof import('node:child_process')>()),
    spawn: vi.fn((_cmd: string, args: string[]) => {
      spawned.push(args);
      return Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn(), exitCode: null, signalCode: null });
    }),
    execSync: vi.fn(() => ''),
  };
});
vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../imessage-bridge.js', () => ({ sendAlert: vi.fn() }));

import { microsoftRouter } from '../../gateway/routes/microsoft.js';
import { autoStartTunnel, enableTunnel, stopTunnel } from '../tunnel.js';
import { freshDoneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { runMigrations } from '../../db/migrations.js';
import { dojoDir } from '../../home.js';

fs.mkdirSync(dojoDir(), { recursive: true });
freshDoneDb();
runMigrations();
afterEach(() => { stopTunnel(); spawned.length = 0; vi.unstubAllEnvs(); });
afterAll(() => vi.restoreAllMocks());

/** Switches the tunnel on in Settings, then starts it again as a restart does. */
function ports(): string[] {
  enableTunnel('quick');
  stopTunnel();
  autoStartTunnel();
  return spawned.map((args) => args[args.indexOf('--url') + 1]);
}

describe('the tunnel starts on the port of the page', () => {
  it('is the server\'s own port on an installed Dojo', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DOJO_PORT', '3555');
    expect(ports()).toEqual(['http://localhost:3555', 'http://localhost:3555']);
  });

  it('is the dev server\'s port when run from source', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('DOJO_PORT', '3001');
    expect(ports()).toEqual(['http://localhost:3000', 'http://localhost:3000']);
  });

  it('is where a Microsoft sign-in comes back to', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DOJO_PORT', '3555');
    const res = await microsoftRouter.request('/callback');
    expect(new URL(res.headers.get('location')!).host).toBe('localhost:3555');
  });
});
