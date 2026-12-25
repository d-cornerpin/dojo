// A queued file is delivered when the message that carries it is written, not before; a queue write that fails is told.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { AGENT, db, freshDesk } from './helpers/scripted-turn.js';
import { queuePendingAttachments, type PendingAttachment } from '../../pending-attachments.js';
import { flushStrandedAttachments } from '../steps/teardown/attachment-flush.js';
import type { TeardownContext } from '../steps/teardown/index.js';
import { openTurnContext } from '../../turn-context.js';
import { runMigrations } from '../../../db/migrations.js';

const file = (name: string): PendingAttachment => ({ fileId: name, filename: name, mimeType: 'image/png', size: 1, path: `/tmp/${name}`, category: 'image' });
const delivered = (): number => (db().prepare('SELECT COUNT(*) AS n FROM turn_artifacts WHERE delivered_at IS NOT NULL').get() as { n: number }).n;
const queued = (): number => (db().prepare('SELECT COUNT(*) AS n FROM turn_artifacts').get() as { n: number }).n;
const flush = (): Promise<void> => flushStrandedAttachments({ agentId: AGENT, turnNumber: 1, chosenConversationId: null, counterparty: { kind: 'user' } } as unknown as TeardownContext);

beforeEach(() => {
  freshDesk(runMigrations);
  openTurnContext(AGENT).turnNumber = 1;
});

describe('files queued for a reply', () => {
  it('stay queued when the message cannot be written, and go out with the next try', async () => {
    queuePendingAttachments(AGENT, [file('a.png')]);
    db().exec("CREATE TRIGGER no_messages BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await flush();
    expect(delivered()).toBe(0);
    db().exec('DROP TRIGGER no_messages');
    await flush();
    expect(delivered()).toBe(1);
  });

  it('a queue write that fails is thrown to the tool, and no part of the batch is queued', () => {
    db().exec("CREATE TRIGGER second_fails BEFORE INSERT ON turn_artifacts WHEN NEW.path = '/tmp/b.png' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect(() => queuePendingAttachments(AGENT, [file('a.png'), file('b.png')])).toThrow('disk full');
    expect(queued()).toBe(0);
  });
});
