// A memory an agent saved after reading outside text says so on its "same matter" line, in the same
// bracket form the vault line already uses; a memory the agent saved itself renders as it always has.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));
// The lane resolves obligation-shaped hits against the work board; here no recalled memory is a promise.
vi.mock('../../work/obligation-memory.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isObligationNote: async () => false,
}));
vi.mock('../../tools/tool-docs.js', () => ({
  measureAgentToolPayloadTokens: async () => 1000,
}));
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'x', toolCalls: [], usage: {} }),
  getContextWindow: () => 200000,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));

import { runMigrations } from '../../db/migrations.js';
import { renderRecallLane, renderRecalledBlock } from '../recall-lane.js';

const AGENT = 'agent-sibling-source';
const TALENT = 'Talent contract: two actors, one day only.';
let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-sib-source-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Keeper', 'idle')").run(AGENT);
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** The sibling's rendered line, as the block shows it. */
const siblingLine = (source?: string): string => {
  const render = renderRecallLane({
    agentId: AGENT, includeVault: true, excludeIds: new Set(),
    msgHits: [], alreadyAnsweredAskIds: new Set(),
    vaultHits: [{ id: 'v-talent', type: 'fact', content: TALENT, citation: null, source, matter: 'spring campaign shoot' }],
  });
  return renderRecalledBlock(render!.payload!)!.split('\n').find((l) => l.startsWith('- (same matter:'))!;
};

describe('a sibling memory says where it came from', () => {
  it('a sibling saved after reading outside text carries the note on its same-matter line', () => {
    expect(siblingLine('outside'))
      .toBe('- (same matter: spring campaign shoot) [saved after reading outside text] ' + TALENT);
  });

  it('a sibling the agent saved renders its same-matter line as it always has', () => {
    expect(siblingLine('agent')).toBe(`- (same matter: spring campaign shoot) ${TALENT}`);
  });
});
