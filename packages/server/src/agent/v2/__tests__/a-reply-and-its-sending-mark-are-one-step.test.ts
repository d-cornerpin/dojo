// A queued reply's "sending" mark is written in the same step as the reply: it is there before anything after the
// commit runs, and a step that throws leaves neither.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { afterCommit, withUnit } from '../../../db/unit.js';
import { queueReply } from '../deliveries.js';
import { freshReplyDb, testDb, AGENT, PERSON } from './helpers/reply-sender.js';

const counts = (): { replies: number; marks: number } => ({
  replies: (testDb().prepare("SELECT COUNT(*) AS n FROM deliveries WHERE outcome = 'pending'").get() as { n: number }).n,
  marks: (testDb().prepare("SELECT COUNT(*) AS n FROM messages WHERE role = 'system' AND content LIKE '%sending%'").get() as { n: number }).n,
});
const queue = (): void => {
  queueReply({ agentId: AGENT, turnNumber: 1, root: null, text: 'The venue is free on Friday.', address: { channel: 'imessage', to: PERSON } });
};

beforeEach(() => { freshReplyDb(runMigrations); });

describe('a reply and its sending mark are one step', () => {
  it('the mark exists before any after-commit effect runs', () => {
    let seen: ReturnType<typeof counts> | null = null;
    withUnit(() => { queue(); afterCommit(() => { seen = counts(); }); });
    expect(seen).toEqual({ replies: 1, marks: 1 });
  });

  it('a step that throws leaves neither the reply nor the mark', () => {
    expect(() => withUnit(() => { queue(); throw new Error('stop'); })).toThrow('stop');
    expect(counts()).toEqual({ replies: 0, marks: 0 });
  });
});
