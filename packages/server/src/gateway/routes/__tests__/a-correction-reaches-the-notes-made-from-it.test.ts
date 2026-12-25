// The owner corrects or removes one saved note: the joined note made from it, which is the one the agent sees,
// carries the correction or goes, and the other notes it was made from stand in the view again.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
const refreshed = vi.hoisted(() => [] as unknown[]);
vi.mock('../../../db/connection.js', () => ({
  getDb: () => mockDb.current!, getDbPath: () => ':memory:', closeDb: () => {},
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../memory/embeddings.js', () => ({
  queueEmbedding: () => {}, refreshEmbedding: (_kind: string, id: string) => { refreshed.push(id); }, getEmbeddingStatus: () => ({ embedded: 0 }),
}));

import { runMigrations } from '../../../db/migrations.js';
import { getContextSummaries } from '../../../memory/dag.js';
import { memoryRouter } from '../memory.js';

const AGENT = 'agent-correction';
const note = (id: string, content: string, from: string[] = []): void => {
  mockDb.current!.prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
    VALUES (?, ?, ?, ?, ?, 9, '2026-01-05 10:00:00', '2026-01-05 11:00:00')`).run(id, AGENT, from.length ? 1 : 0, from.length ? 'condensed' : 'leaf', content);
  for (const child of from) mockDb.current!.prepare('INSERT INTO summary_parents (summary_id, parent_id) VALUES (?, ?)').run(id, child);
};
const inView = (): Record<string, string> => Object.fromEntries(getContextSummaries(AGENT).map((s) => [s.id, s.content]));
const send = async (method: string, id: string, content?: string): Promise<void> => {
  const res = await memoryRouter.request(`/${AGENT}/summary/${id}`, {
    method, headers: { 'content-type': 'application/json' }, ...(content === undefined ? {} : { body: JSON.stringify({ content }) }),
  });
  expect(res.status).toBe(200);
};

beforeEach(() => {
  refreshed.length = 0;
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Note Desk', 'idle', '{}')").run(AGENT);
  note('meeting', 'The meeting is on Monday, in the hall.\nBring the seals.');
  note('crates', 'Crate 7 is sealed.');
  note('joined', 'Meeting Monday, crate 7 sealed.', ['meeting', 'crates']);
  note('top', 'All: meeting Monday, crate 7 sealed.', ['joined']);
});

describe('a correction to a saved note', () => {
  it('is said last, dated, in every note made from it, and only what is new is said', async () => {
    await send('PUT', 'meeting', 'The meeting is on Tuesday, in the hall.\nBring the seals.');

    expect(Object.keys(inView())).toEqual(['top']);
    expect(inView().top).toMatch(/^All: meeting Monday, crate 7 sealed\.\n\nCorrected by the owner on \w+ \d+, \d{4}.*: The meeting is on Tuesday, in the hall\.$/);
    expect(refreshed).toEqual(['meeting', 'joined', 'top']);
  });

  it.each([
    ['a line', 'Bring the seals.'],
    ['a phrase inside a line', 'The meeting is on Monday.\nBring the seals.'],
    ['a line while another is corrected', 'The meeting is on Tuesday, in the hall.'],
  ])('that takes out %s withdraws the notes that still say it', async (_what, text) => {
    await send('PUT', 'meeting', text);
    expect(inView()).toEqual({ meeting: text, crates: 'Crate 7 is sealed.' });
  });

  it('that changes no words leaves the notes made from it alone', async () => {
    await send('PUT', 'meeting', 'The meeting is  on Monday,\nin the hall. Bring the seals.\n');
    expect(inView()).toEqual({ top: 'All: meeting Monday, crate 7 sealed.' });
  });
});

describe('removing a saved note', () => {
  it('withdraws every note made from it and keeps the others it was made from', async () => {
    await send('DELETE', 'meeting');
    expect(inView()).toEqual({ meeting: '[removed by the owner]', crates: 'Crate 7 is sealed.' });
  });

  it('does not bring back a joined note\'s words once the owner removed that note too', async () => {
    await send('DELETE', 'joined');
    await send('DELETE', 'meeting');
    expect(inView()).toEqual({ joined: '[removed by the owner]' });
  });
});
