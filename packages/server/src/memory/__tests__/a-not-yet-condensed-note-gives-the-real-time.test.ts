// A not-yet-condensed note names when its rows were written in the one form every other "when" block uses.
// Reading the loader's zoneless TEXT as local time once stamped the note hours off the real instant on a box
// west of UTC, so the note is checked in a fixed zone here and that shift cannot hide.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const PREV_TZ = process.env.TZ;

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { getMessagesByIds } from '../store.js';
import { renderInstant } from '../message-stamp.js';
import { placeholderText } from '../uncondensed-head.js';

const AGENT = 'agent-note-clock';
const T_FIRST = Date.UTC(2026, 11, 13, 23, 50, 0);
const T_LAST = T_FIRST + 60_000;
const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  process.env.TZ = 'America/Los_Angeles';
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Note Clock', 'idle')").run(AGENT);
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  if (PREV_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = PREV_TZ;
});

describe('a not-yet-condensed note gives the real time', () => {
  it('the note holds the instants its rows were written, rendered the way every other block renders them', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('America/Los_Angeles');
    const first = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: '[u1] Check the seal on crate 7.' });
    const last = insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: '[a1] Seal on crate 7 logged.' });
    db().prepare('UPDATE messages SET created_at = ? WHERE seq = ?').run(T_FIRST, first.seq);
    db().prepare('UPDATE messages SET created_at = ? WHERE seq = ?').run(T_LAST, last.seq);
    const note = placeholderText(getMessagesByIds([first.id, last.id]));
    expect(note).toContain(renderInstant(T_FIRST)!);
    expect(note).toContain(renderInstant(T_LAST)!);
    expect(note).not.toContain('2026-12-14');
  });

  it('a row whose stored instant gives the loader no time at all says an unrecorded time', () => {
    // Beyond year 9999 SQLite's datetime() yields NULL, so the loader hands back no time to render.
    const row = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: '[u1] This row lost its clock.' });
    db().prepare('UPDATE messages SET created_at = ? WHERE seq = ?').run(Date.UTC(10000, 0, 1), row.seq);
    expect(placeholderText(getMessagesByIds([row.id]))).toContain('an unrecorded time');
  });
});
