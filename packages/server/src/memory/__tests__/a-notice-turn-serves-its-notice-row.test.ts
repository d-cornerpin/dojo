// A mail or voicemail notice that starts a turn has no request root, so the served-row reader has nothing to
// name. The turn's own record says which row it answers: on a notice turn that is the notice itself.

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

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { answeredMessageId } from '../served-ask.js';

const AGENT = 'primary';
const NOTICE = 'notice-row';
let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-notice-served-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Sw', 'idle')").run(AGENT);
  db.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
    .run(JSON.stringify({ provider: 'ollama', model: 'old-embedder' }));
  insertMessage({
    id: NOTICE, agentId: AGENT, role: 'user', lane: 'owner', channel: 'email',
    senderId: 'someone@example.test', content: 'Your booking is confirmed for the shoot.',
    inboundMeta: JSON.stringify({ channel: 'email', sender: 'someone@example.test' }),
  });
});

afterEach(() => {
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** The turn the notice started: no root, the notice row named as its source, on the given address kind. */
function noticeTurn(kind: 'notification' | 'engine', withRow = true): void {
  const bag = openTurnContext(AGENT);
  bag.turnNumber = 7;
  bag.address = { kind, isOwner: false, senderId: null, inboundChannel: 'email', name: '' } as never;
  if (withRow) {
    mockDb.current!.prepare(`INSERT INTO turns (agent_id, turn_number, kind, subject_kind, source_message_id, answered, effectful_calls, started_at)
                             VALUES (?, 7, NULL, 'none', ?, 0, 0, datetime('now'))`).run(AGENT, NOTICE);
  }
}

describe('a notice turn serves its notice row', () => {
  it('the turn a notice started answers the notice itself', () => {
    noticeTurn('notification');
    expect(answeredMessageId(AGENT)).toBe(NOTICE);
  });

  it('an engine turn on the same row answers nothing', () => {
    noticeTurn('engine');
    expect(answeredMessageId(AGENT)).toBeNull();
  });

  it('a notice turn with no row of its own answers nothing', () => {
    noticeTurn('notification', false);
    expect(answeredMessageId(AGENT)).toBeNull();
  });

  it('with no turn running, the notice answers nothing', () => {
    expect(answeredMessageId(AGENT)).toBeNull();
  });
});
