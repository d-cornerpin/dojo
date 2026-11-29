// Delegation failure notices keep the silent, refused and empty outcomes counted apart.
// The owner-facing text names who, what and how long, and never renders silence as a reply.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

import {
  tallyPieces, joinFailureReason, joinFailureNotice, joinOpenedAt,
} from '../join-failure-notice.js';
import type { JoinPiece } from '../../work/store.js';

const piece = (state: string, content: string | null = null, who = 'peer'): JoinPiece => ({
  childId: `c-${state}-${Math.random().toString(36).slice(2, 7)}`,
  threadId: 't', state: state as JoinPiece['state'], content,
  resultDeliveryId: null, assigneeAgent: who,
});

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE work (id TEXT PRIMARY KEY, parent_id TEXT, opened_at INTEGER, state TEXT, notes TEXT);
    CREATE TABLE work_events (id INTEGER PRIMARY KEY, work_id TEXT, kind TEXT, payload TEXT)`);
  mockDb.current = db;
});

// tallyPieces keeps the three failure kinds apart, with open pieces counted as silence.

describe('§1 the pieces\' own states say which failure happened', () => {
  it('a silent piece, a refusing piece and an empty piece are counted apart', () => {
    expect(tallyPieces([piece('abandoned')])).toEqual({ refused: 0, empty: 0, silent: 1 });
    expect(tallyPieces([piece('failed', 'I cannot do this')])).toEqual({ refused: 1, empty: 0, silent: 0 });
    expect(tallyPieces([piece('done', '')])).toEqual({ refused: 0, empty: 1, silent: 0 });
    // Anything still open is silence too: nothing has come back from it.
    for (const s of ['open', 'claimed', 'blocked']) {
      expect(tallyPieces([piece(s)]).silent, `${s} is not an answer`).toBe(1);
    }
  });

  // The reason stored on the work row tells what happened without asserting a reply.
  it('the recorded reason describes what happened, and never claims a reply that did not come', () => {
    const silent = joinFailureReason([piece('abandoned'), piece('abandoned')]);
    expect(silent).toContain('2 never answered');
    expect(silent, 'nothing came back, so nothing may be called a reply').not.toMatch(/empty|FAIL/);
    expect(silent, '⛔ the audit row may not say they answered either (C1)')
      .not.toMatch(/\bthey answered\b|\band answered\b/);

    const mixed = joinFailureReason([piece('abandoned'), piece('failed', 'no'), piece('done', '')]);
    expect(mixed).toContain('1 never answered');
    expect(mixed).toContain('1 replied FAIL');
    expect(mixed).toContain('1 replied with nothing usable');
  });
});

// The owner-facing notice names who, what and how long, and never renders silence as a reply.

describe('§2 the owner-facing notice', () => {
  function seedOpened(parent: string, secondsAgo: number): void {
    mockDb.current!.prepare('INSERT INTO work (id, parent_id, opened_at) VALUES (?, ?, ?)')
      .run(`${parent}-child`, parent, Date.now() - secondsAgo * 1000);
  }

  it('⚠ THE REPORT\'S CASE: nothing came back, and it says only that, without calling it a reply', () => {
    seedOpened('p1', 45);
    const text = joinFailureNotice({
      parentWorkId: 'p1',
      pieces: [piece('abandoned', null, 'ana')],
      names: ['Advisor'],
      questionSnippet: 'can you pull the figures',
    });

    expect(text, 'who it went to').toContain('Advisor');
    expect(text, 'how long it waited').toMatch(/waited 45 seconds/);
    expect(text, 'what was asked').toContain('can you pull the figures');
    expect(text, 'that no answer came').toMatch(/nothing came back from them/);
    expect(text, '⛔ and silence is never rendered as a reply (C1)')
      .not.toMatch(/\bthey answered\b|\band answered\b/);
    expect(text, 'it claims no delivery or error state the record does not show').not.toMatch(/delivered|errored/);
    expect(text, 'and it must not describe silence as a reply')
      .not.toMatch(/came back empty, failed or abandoned/i);
  });

  it('names several recipients when the work was split', () => {
    seedOpened('p2', 600);
    const text = joinFailureNotice({
      parentWorkId: 'p2',
      pieces: [piece('abandoned'), piece('abandoned')],
      names: ['Advisor', 'Grandpa'],
      questionSnippet: '',
    });
    expect(text).toContain('Advisor');
    expect(text).toContain('Grandpa');
    expect(text, 'ten minutes reads as minutes, not 600 seconds').toMatch(/waited 10 minutes/);
    expect(text).toMatch(/nothing came back from any of them/);
    expect(text, '⛔ nor may several silent peers be rendered as having replied (C1)')
      .not.toMatch(/\bthey answered\b|\band answered\b/);
  });

  it('a genuine refusal is reported as a refusal, not as silence', () => {
    seedOpened('p3', 30);
    const text = joinFailureNotice({
      parentWorkId: 'p3',
      pieces: [piece('failed', 'I do not have web access')],
      names: ['Advisor'],
      questionSnippet: '',
    });
    expect(text).toMatch(/replied FAIL/);
    expect(text, 'something did come back, so this is not a non-response')
      .not.toMatch(/never answered/);
  });

  it('survives having nothing to say about the clock', () => {
    // With no `work` row `joinOpenedAt` is null, so the notice omits the wait instead of inventing one.
    expect(joinOpenedAt('absent')).toBeNull();
    const text = joinFailureNotice({
      parentWorkId: 'absent', pieces: [piece('abandoned')], names: ['Advisor'], questionSnippet: '',
    });
    expect(text).toContain('Advisor');
    expect(text).not.toMatch(/NaN|undefined|null/);
    expect(text).not.toMatch(/waited/);
  });
});
