// The search made for permanent deletion lists only rows holding the typed text, and shows where.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
vi.mock('../../../db/connection.js', () => ({
  getDb: () => mockDb.current!, getDbPath: () => ':memory:', closeDb: () => {},
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { createLeafSummary } from '../../../memory/dag.js';
import { openTrackerTask } from '../../../work/tracker-store.js';
import { writeTaskLog } from '../../../tracker/task-log.js';
import { memoryRouter } from '../memory.js';

const AGENT = 'agent-forensic';

interface Hit { kind: string; preview: string }
const find = async (q: string): Promise<Hit[]> => {
  const res = await memoryRouter.request(`/forensic-search?q=${encodeURIComponent(q)}`);
  return ((await res.json()) as { data: { hits: Hit[] } }).data.hits;
};

beforeAll(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Forensic Desk', 'idle', '{}')").run(AGENT);
  const source = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: 'source' }).id;
  for (const text of ['the file_name is set', 'the file name is set', 'a 100% match', 'a 100 percent match', 'a back\\slash']) {
    createLeafSummary(AGENT, text, 4, [source], '2026-01-05 10:00:00', '2026-01-05 11:00:00');
  }
  const task = openTrackerTask({ title: 'Call the plumber', assignedTo: AGENT, createdBy: AGENT, origin: { kind: 'user_direct', sourceMessageId: null, turn: null, convKey: null } });
  mockDb.current.prepare("UPDATE work SET notes = 'the old gate code is 4411', goal = 'A room for 40', result = 'Booked for 40', evidence_json = ? WHERE id = ?")
    .run(JSON.stringify([{ kind: 'command', ref: 'book-room --seats 40' }]), task);
  writeTaskLog({ taskId: task, fromEntity: 'owner', entryKind: 'observation', note: 'the spare key under the mat' });
});

describe('the forensic search', () => {
  it('reads %, _ and a backslash as the characters typed', async () => {
    expect((await find('file_name')).map((h) => h.preview)).toEqual(['the file_name is set']);
    expect((await find('100%')).map((h) => h.preview)).toEqual(['a 100% match']);
    expect((await find('k\\s')).map((h) => h.preview)).toEqual(['a back\\slash']);
  });

  it('shows the words of a task found by its notes', async () => {
    const [hit] = await find('gate code');
    expect(hit).toMatchObject({ kind: 'task', preview: expect.stringContaining('gate code is 4411') });
  });

  it('finds a task by a note in its activity', async () => {
    expect(await find('spare key under')).toMatchObject([{ kind: 'task', preview: expect.stringContaining('spare key under the mat') }]);
  });

  it('finds a task by its goal, its result and its evidence', async () => {
    for (const words of ['A room for 40', 'Booked for 40', 'book-room --seats']) {
      expect(await find(words)).toMatchObject([{ kind: 'task', preview: expect.stringContaining(words) }]);
    }
  });

  it('lists the newest of a kind up to the limit it gives, and names the agent', async () => {
    const add = mockDb.current!.prepare("INSERT INTO vault_entries (id, agent_id, type, content) VALUES (?, ?, 'fact', 'the spare wheel')");
    for (let i = 0; i < 80; i++) add.run(`wheel-${i}`, AGENT);
    const res = await memoryRouter.request('/forensic-search?q=spare%20wheel');
    const { data } = await res.json() as { data: { limit: number; hits: Array<{ agentName: string }> } };
    expect(data.limit).toBe(50);
    expect(data.hits).toHaveLength(50);
    expect(data.hits[0].agentName).toBe('Forensic Desk');
  });
});
