// The recovery door's world: a scratch home, an in-memory migrated database, and the socket, runtime, agent
// transport, child process and iMessage runner mocked. Each file keeps its own vi.mock lines (H = this module),
// then calls openRecoveryDb in beforeEach and closeRecoveryDb in afterEach:
//
//   vi.mock('../../../home.js', async () => (await import(H)).homeMock('<folder>'));
//   vi.mock('../../../db/connection.js', async () => (await import(H)).connectionMock('<folder>'));
//   vi.mock('../../../gateway/ws.js', async () => (await import(H)).wsMock());
//   vi.mock('../../runtime.js', async () => (await import(H)).runtimeMock());
//   vi.mock('../../a2a-transport.js', async () => (await import(H)).a2aTransportMock());
//   vi.mock('node:child_process', async (orig) => (await import(H)).childProcessMock(await orig()));
//   vi.mock('../../services/imessage-run.js', async (orig) => (await import(H)).imessageRunMock(await orig()));
//
// The paths above are right for a test in src/agent/__tests__/; a test in a deeper folder adds one `../` per level.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { vi } from 'vitest';

/** Every event the product broadcast, and every child process run recorded as JSON. */
export const broadcasts: Array<Record<string, unknown>> = [];
export const transport: string[] = [];

const state: { db: Database.Database | null } = { db: null };
export const db = (): Database.Database => {
  if (!state.db) throw new Error('recovery-door: test DB not initialized');
  return state.db;
};
const homeRoot = (folder: string): string => path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), folder);

export const homeMock = (folder: string) => ({
  homeDir: (): string => homeRoot(folder),
  dojoDir: (...segs: string[]): string => path.join(homeRoot(folder), '.dojo', ...segs),
});
export const connectionMock = (folder: string) => ({
  getDb: db,
  closeDb: vi.fn(),
  getDbPath: () => path.join(homeRoot(folder), 'dojo.db'),
});
export const wsMock = () => ({
  broadcast: (e: Record<string, unknown>) => { broadcasts.push(e); },
  stampPersistedRow: (e: unknown) => e,
});
export const runtimeMock = () => ({
  getAgentRuntime: () => ({
    notifyPrimaryOfInjury: vi.fn(async () => undefined),
    handleMessage: vi.fn(async () => undefined),
  }),
});
export const a2aTransportMock = () => ({ deliverA2AMessage: vi.fn(async () => ({ delivered: true })) });
export const childProcessMock = (orig: object) => {
  const record = (...a: unknown[]): string => { transport.push(JSON.stringify(a)); return ''; };
  return { ...orig, default: { ...orig, execSync: record, execFileSync: record }, execSync: record, execFileSync: record };
};
// The bridge runs imsg/osascript through its async runner; the recorder above takes each run, so the real programs are never started.
export const imessageRunMock = async (orig: object) => {
  const cp = await import('node:child_process');
  return {
    ...orig,
    runMessagesProgram: async (program: string, argv: readonly string[], opts: object) => String(cp.execFileSync(program, [...argv], opts)),
    wasCutByTheStop: () => false,
  };
};

/** A fresh home folder and an in-memory migrated database seeded with the approved sender, provider prov-a, model m-a and the Healer.
 *  Migrations load here, not at module load: the connection mock's factory imports this module, so a static import would circle. */
export async function openRecoveryDb(folder: string): Promise<void> {
  fs.rmSync(homeRoot(folder), { recursive: true, force: true });
  fs.mkdirSync(path.join(homeRoot(folder), '.dojo', 'logs'), { recursive: true });
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  state.db = d;
  const { runMigrations } = await import('../../../db/migrations.js');
  runMigrations();
  transport.length = 0;
  broadcasts.length = 0;
  d.prepare(`INSERT INTO config (key, value) VALUES ('imessage_approved_senders', ?)`)
    .run(JSON.stringify([{ address: 'owner@example.test', name: 'Owner', is_primary: true }]));
  d.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('prov-a', 'Cloud Provider', 'openai-compatible', 'api_key')`).run();
  d.prepare(`INSERT INTO models (id, provider_id, name, api_model_id) VALUES ('m-a', 'prov-a', 'Model A', 'model-a')`).run();
  d.prepare("INSERT INTO agents (id, name, status, model_id) VALUES ('hl', 'Healer', 'idle', 'm-a')").run();
  d.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_agent_id', 'hl')").run();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
}

export function closeRecoveryDb(): void {
  vi.clearAllTimers();
  vi.useRealTimers();
  state.db?.close();
  state.db = null;
}
