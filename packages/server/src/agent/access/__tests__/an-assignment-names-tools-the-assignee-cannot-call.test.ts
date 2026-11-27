// Names only: the check matches tool names in the assignment text, never intent from prose.
// A mismatch prints the executor's own verdict as the warning, worded so the spawner can act.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { join } from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
}));
// Nothing in this suite needs the runtime, so its turn loop never loads into the worker.
vi.mock('../../runtime.js', () => ({
  getAgentRuntime: () => ({ handleMessage: async () => { /* no-op */ } }),
}));
// Stubbed: the real logger queues fs writes, and runMigrations logs enough to flood a worker.
vi.mock('../../../logger.js', () => ({
  createLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
  setLogLevel: () => { /* no-op */ },
  setLogBroadcast: () => { /* no-op */ },
  readLogEntries: () => [],
}));
// Never resolves the real home: it reads the private DOJO_HOME the vitest setup gives each worker.
vi.mock('../../../home.js', async () => {
  const p = await import('node:path');
  const home = process.env.DOJO_HOME;
  if (!home) throw new Error('DOJO_HOME is unset: vitest.setup.ts gives each worker its own home');
  return {
    homeDir: (): string => home,
    dojoDir: (...segs: string[]): string => p.join(home, '.dojo', ...segs),
  };
});

import { runMigrations } from '../../../db/migrations.js';
import { forgetAccessGrants } from '../read.js';
import { deriveLegacyGrants } from '../derive.js';
import {
  namedTools, assignmentCapabilityMismatch, mismatchWarning, MISMATCH_NAMED_MAX,
} from '../../tools/assignment-capability.js';
import type { AccessGrants } from '@dojo/shared';

const db = (): Database.Database => mockDb.current!;

function agent(id: string, mutate?: (g: AccessGrants) => void): void {
  db().prepare(
    `INSERT INTO agents (id, name, status, classification, session_started_at)
     VALUES (?, ?, 'idle', 'ronin', '1970-01-01')`,
  ).run(id, id);
  forgetAccessGrants();
  if (!mutate) return;
  const g = deriveLegacyGrants(id);
  mutate(g);
  db().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ grants: g }), id);
  forgetAccessGrants();
}

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  forgetAccessGrants();
});

// The match counts tool names in the text and never reads intent from prose.

describe('§1 the check counts tool names and never reads intent', () => {
  it('finds the names an instruction actually writes', () => {
    const found = namedTools('Write the line with file_write, and check it with file_read after.');
    expect(found).toContain('file_write');
    expect(found).toContain('file_read');
  });

  // Filesystem prose naming no tool matches nothing on purpose: the executor's refusal catches it.
  it('reads no intent: filesystem prose naming no tool matches nothing', () => {
    expect(namedTools('Write a single short line into a file in the home directory')).toEqual([]);
    expect(namedTools('save the results to disk and then tidy up the folder')).toEqual([]);
    expect(namedTools('')).toEqual([]);
    expect(namedTools(null)).toEqual([]);
  });

  it('⚠ word boundaries, which is the trap t87 paid for in the provider classifier', () => {
    // A substring match would read file_read inside profile_reader; the word boundaries refuse it.
    expect(namedTools('the profile_reader module')).not.toContain('file_read');
    expect(namedTools('xfile_write')).not.toContain('file_write');
    expect(namedTools('file_writes')).not.toContain('file_write');
    for (const text of ['use file_write.', '`file_write`', 'call file_write(path)', 'FILE_WRITE']) {
      expect(namedTools(text), `must match in: ${text}`).toContain('file_write');
    }
  });
});

// The verdict is the executor's own predicate, so a warning cannot be false.

describe('§2 a warning cannot be false, because the gate decides it', () => {
  it('⚠ THE REPORT: an agent without the file group is reported as unable to do the job', () => {
    agent('file-less', (g) => { g.tools.categories = ['Meta', 'Managing Other Agents']; });
    const out = assignmentCapabilityMismatch('file-less', [
      'Write one short line into ~/notes.txt using file_write.',
    ]);
    expect(out.missing, 'the one tool the assignment names, and it cannot call it')
      .toContain('file_write');
  });

  it('an agent that HOLDS the group produces no warning at all', () => {
    agent('capable', (g) => { g.tools.categories = '*'; });
    const out = assignmentCapabilityMismatch('capable', ['use file_write and shell']);
    expect(out.missing, 'no false positives: this agent can do it').toEqual([]);
    expect(out.granted).toContain('file_write');
  });

  it('an unreadable grant record warns about nothing — silence is the safe direction', () => {
    // No agent row at all: a warning on every spawn would teach the spawner to ignore the real ones.
    const out = assignmentCapabilityMismatch('nobody', ['use file_write']);
    expect(out.missing).toEqual([]);
  });
});

// The warning names the tools, the assignee, and the three things the spawner can do.

describe('§3 the warning is actionable by the agent that gets it', () => {
  beforeEach(() => {
    agent('file-less', (g) => { g.tools.categories = ['Meta', 'Managing Other Agents']; });
  });

  it('names the tools, the assignee, the three remedies, and what it DOES hold', () => {
    const w = mismatchWarning({
      agentId: 'file-less', agentName: 'Scribe',
      texts: ['Write the summary with file_write when you are done.'],
    });
    expect(w).toContain('CAPABILITY MISMATCH');
    expect(w).toContain('file_write');
    expect(w).toContain('Scribe');
    expect(w, 'the three things the spawner can actually do about it')
      .toMatch(/widen the grant.*reassign the work.*reword the task/s);
    expect(w, 'and the same held-groups sentence the executor\'s refusal carries')
      .toContain('grants cover');
  });

  it('says nothing when there is nothing to say', () => {
    expect(mismatchWarning({ agentId: 'file-less', agentName: 'Scribe', texts: ['go and think about it'] }))
      .toBe('');
    expect(mismatchWarning({ agentId: 'file-less', agentName: 'Scribe', texts: [null, undefined] }))
      .toBe('');
  });

  it('caps the list rather than printing every name', () => {
    const many = ['file_write', 'file_read', 'shell', 'exec', 'web_fetch', 'web_search', 'imessage_send'];
    const w = mismatchWarning({
      agentId: 'file-less', agentName: 'Scribe', texts: [`use ${many.join(', ')}`],
    });
    const named = many.filter((t) => w.includes(t));
    expect(named.length, 'at most the cap is named').toBeLessThanOrEqual(MISMATCH_NAMED_MAX);
    expect(w).toMatch(/\+\d+ more/);
  });
});
