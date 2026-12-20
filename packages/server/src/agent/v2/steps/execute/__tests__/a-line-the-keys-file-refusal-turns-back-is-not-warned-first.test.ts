// A shell line the keys-file refusal will turn back is not warned first; a line that reaches the keys file
// without spelling its path is still warned once. Nothing here runs a command: only the gate and the broker are asked.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const PRIMARY = 'primary-agent';
const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../../../../config/platform.js')>()),
  isPrimaryAgent: (id: string) => id === PRIMARY,
}));

const { runMigrations } = await import('../../../../../db/migrations.js');
const { runRefusalGates } = await import('../refusal-gates.js');
const { initState } = await import('../../../state.js');
const { authorizeExecShapedCall } = await import('../../../../brokers/exec-seam.js');
const { grantForManifest } = await import('../../../../brokers/grants.js');
const { PRIMARY_AGENT_PERMISSIONS } = await import('../../../../manifest.js');

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare(`INSERT INTO agents (id, name, status, classification) VALUES (?, ?, 'idle', ?)`).run(PRIMARY, 'Main', 'sensei');
});

const gate = (call: { name: string; arguments: Record<string, unknown> }, seen: Set<string>) =>
  runRefusalGates(initState({ agentId: PRIMARY, turnNumber: 1, lastUserMessageContent: null } as never) as never,
    { id: 'c', ...call } as never, { agentId: PRIMARY, turnNumber: 1, turnCtx: { refusedOnceSigs: seen }, counterparty: null, result: { toolCalls: [] } } as never, false).refusal;

describe('a line the keys-file refusal turns back is not warned first', () => {
  it('the gate stays silent and the broker still refuses with the keys-file reason', () => {
    const main = grantForManifest(PRIMARY, PRIMARY_AGENT_PERMISSIONS);
    for (const script of ['rm ~/.dojo/secrets.yaml', 'echo x > ~/.dojo/secrets.yaml', 'chmod 600 ~/.dojo/secrets.yaml']) {
      expect(gate({ name: 'shell', arguments: { script } }, new Set()), script).toBeNull();
      const verdict = authorizeExecShapedCall(main, 'shell', script);
      expect(verdict.allowed ? '' : verdict.reason, script).toMatch(/keys file.*Settings.*owner/);
    }
  });

  it('a line that reaches the keys file without spelling its path is warned once, then passes', () => {
    const call = { name: 'shell', arguments: { script: 'cd ~/.dojo && rm secrets.yaml' } };
    const seen = new Set<string>();
    expect(gate(call, seen)?.content).toMatch(/repeat the exact same call in this same turn and it will run\.$/);
    expect(gate(call, seen)).toBeNull();
  });
});
