// A file reply a crash left between two files: each file that went is on the queued reply's record and goes no more,
// and words already sent still count when nothing else can go.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { deliverDueReplies } from '../channel-sender.js';
import { queuePendingAttachments } from '../../pending-attachments.js';
import { freshReplyDb, imessage, replyRows, testDb, AGENT, T0 } from './helpers/reply-sender.js';
import { imessageTurn } from './helpers/imessage-turn.js';

const dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-test-files-'));
const [one, two] = ['one.pdf', 'two.pdf'].map((name) => { const p = path.join(dir, name); fs.writeFileSync(p, name); return p; });
const payload = (): string => testDb().prepare('SELECT payload_json FROM deliveries WHERE payload_json IS NOT NULL').pluck().get() as string;
let midway = '';

/** The row as a crash during the second file left it: its lease taken, its record as it stood then. */
function crashedDuringTheSecondFile(): void {
  testDb().prepare("UPDATE deliveries SET outcome = 'pending', attempts = 1, next_attempt_at = ?, payload_json = ? WHERE payload_json IS NOT NULL").run(T0, midway);
  imessage.sent = [];
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  freshReplyDb(runMigrations);
  const turn = imessageTurn();
  queuePendingAttachments(AGENT, [one, two].map((p, i) => ({ fileId: `f${i}`, filename: path.basename(p), mimeType: 'application/pdf', size: 7, path: p, category: 'pdf' as const })));
  await turn.say('Here are the plans.');
  await turn.finalize();
  imessage.sendFile.mockImplementation(async (_to, p) => { if (p === two) midway = payload(); return null; });
  await deliverDueReplies(Date.now());
  imessage.sendFile.mockReset();
});

describe('a file that went is not sent again after a restart', () => {
  it('only the file still owed goes', async () => {
    crashedDuringTheSecondFile();
    imessage.sendFile.mockResolvedValue(null);
    await deliverDueReplies(T0);
    expect(imessage.sent).toEqual([`file ${two}`]);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered' }]);
  });

  it('when that file cannot go, the reply still counts as delivered', async () => {
    crashedDuringTheSecondFile();
    imessage.sendFile.mockResolvedValue('Messages could not send it');
    await deliverDueReplies(T0);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered', detail: expect.stringContaining('two.pdf') }]);
  });
});
