// When a stranded file rides the reply to an iMessage requester and does not land (the send says no, or it
// throws), the agent is woken and told (no owner alert: the agent tells the person). A file that lands says nothing extra.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const woken = vi.hoisted(() => vi.fn(async (_n: { agentId: string; brief: string }) => {}));
const plainNotice = vi.hoisted(() => vi.fn());
const sendAlert = vi.hoisted(() => vi.fn(async () => {}));
const messages = vi.hoisted(() => ({ state: 'pending' as 'pending' | 'sent' | 'failed' | 'unknown' }));
vi.mock('../../../services/imessage-sent-check.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fileVerdictSince: () => ({ ...messages, error: 25 }) }));
vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
const ownSend = vi.hoisted(() => vi.fn());
vi.mock('../../../services/imessage-bridge.js', async (orig) => ({
  ...(await import('./helpers/reply-sender.js')).bridgeMock(await orig()), sendAlert, sendIMessageWithAttachments: ownSend, getIMBridgeStatus: () => ({ running: true }),
}));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../wake-with-notice.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), tellAgentAndWake: woken }));
vi.mock('../../agent-notice.js', () => ({ postAgentNotice: plainNotice }));

import '../../tools/cat/comms.js';
import { executeTool } from '../../tools/index.js';
import { runMigrations } from '../../../db/migrations.js';
import { queuePendingAttachments } from '../../pending-attachments.js';
import { deliverDueReplies } from '../channel-sender.js';
import { STILL_UPLOADING } from '../../../services/imessage-bridge.js';
import { freshReplyDb, imessage, testDb, AGENT, PERSON } from './helpers/reply-sender.js';
import { imessageTurn } from './helpers/imessage-turn.js';

const report = path.join(fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-test-files-')), 'report.pdf');
fs.writeFileSync(report, 'a report');
const second = path.join(path.dirname(report), 'second.pdf');
fs.writeFileSync(second, 'another');
const NO_HELPER = 'no iMessage helper (imsg) that can send files is installed; the Dojo repairs it at start-up';
const strand = () => queuePendingAttachments(AGENT, [{ fileId: 'f1', filename: 'report.pdf', mimeType: 'application/pdf', size: 8, path: report, category: 'pdf' }]);

async function replyWithStrandedFile(): Promise<void> {
  const turn = imessageTurn();
  await turn.say('The report is attached.');
  strand();
  await turn.finalize();
  await deliverDueReplies(Date.now());
}

beforeEach(() => { freshReplyDb(runMigrations); woken.mockClear(); plainNotice.mockClear(); sendAlert.mockClear(); messages.state = 'pending'; });
afterEach(() => { vi.useRealTimers(); });

describe('a stranded file that does not reach iMessage', () => {
  it('is reported when the send answers no', async () => {
    imessage.sendFile.mockResolvedValue(NO_HELPER);
    await replyWithStrandedFile();
    expect(sendAlert).not.toHaveBeenCalled();   // the platform does not message the owner; the agent tells the person
    expect(woken).toHaveBeenCalledTimes(1);
    const { agentId, brief } = woken.mock.calls[0][0];
    expect(agentId).toBe(AGENT);
    expect(brief).toContain('report.pdf');
    expect(brief).toContain('imessage_send');   // names how to reach the requester
    expect(brief).toContain(PERSON);
  });

  it('is reported when the send throws', async () => {
    imessage.sendFile.mockRejectedValue(new Error('imsg down'));
    await replyWithStrandedFile();
    expect(sendAlert).not.toHaveBeenCalled();
    expect(woken).toHaveBeenCalledTimes(1);
  });

  it('says nothing extra when the file landed', async () => {
    await replyWithStrandedFile();
    expect(imessage.sendFile).toHaveBeenCalledTimes(1);
    expect(sendAlert).not.toHaveBeenCalled();
    expect(woken).not.toHaveBeenCalled();
  });
});

describe('a stranded file after an early answer', () => {
  it('rides a row that is not the answer, and its failure is told once, after its one try', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });   // only the passes below send, on a still clock
    imessage.sendFile.mockResolvedValue(NO_HELPER);
    const turn = imessageTurn();
    await turn.answerEarly('The report is ready.');
    strand();
    await turn.finalize();
    let now = Date.now() + 1000;
    for (const wait of [30_000, 120_000, 600_000, 1_800_000, 0]) { await deliverDueReplies(now); now += wait; }
    const rows = testDb().prepare('SELECT tool, outcome FROM deliveries WHERE payload_json IS NOT NULL ORDER BY rowid').all();
    expect(rows).toEqual([{ tool: 'auto-route', outcome: 'delivered' }, { tool: 'download-links', outcome: 'failed' }]);
    expect(imessage.sent.filter((s) => s === 'The report is ready.')).toHaveLength(1);
    expect(woken).toHaveBeenCalledTimes(1);
    expect(woken.mock.calls[0][0].brief).toContain('report.pdf');
  });
});

describe('a stranded file with no caption from the agent', () => {
  it('is shown and texted with NO engine-written words, and the agent is told it was delivered', async () => {
    const turn = imessageTurn();
    strand();
    await turn.finalize();
    await deliverDueReplies(Date.now());
    const shown = testDb().prepare("SELECT content FROM messages WHERE role = 'assistant' AND attachments IS NOT NULL").get() as { content: string };
    expect(shown.content).toBe('');
    expect(imessage.sent).toEqual([`file ${report}`]);   // no words on the channel either
    expect(plainNotice).toHaveBeenCalledTimes(1);
    expect(plainNotice.mock.calls[0][0].brief).toContain('report.pdf');
    expect(plainNotice.mock.calls[0][0].brief).toMatch(/no caption/i);
  });

  /** A reply whose stranded file(s) get these answers from the send; the clock is held so the looks into Messages can be run. */
  async function upload(...answers: string[]): Promise<void> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    for (const why of answers) imessage.sendFile.mockResolvedValueOnce(why);
    const turn = imessageTurn();
    queuePendingAttachments(AGENT, answers.map((_, i) => ({ fileId: `f${i}`, filename: `${i}.pdf`, mimeType: 'application/pdf', size: 8, path: i === 0 ? report : second, category: 'pdf' })));
    await turn.finalize();
    await deliverDueReplies(Date.now());
  }
  const lost = (): string[] => plainNotice.mock.calls.map((c) => (c[0] as { brief: string }).brief).filter((b) => b.includes('did NOT reach'));

  it('is not told as lost while Messages is still uploading it, nor when it then goes', async () => {
    await upload(STILL_UPLOADING);
    expect(testDb().prepare('SELECT outcome FROM deliveries WHERE payload_json IS NOT NULL').all()).toEqual([{ outcome: 'failed' }]);
    await vi.advanceTimersByTimeAsync(90_000);
    messages.state = 'sent';
    await vi.advanceTimersByTimeAsync(90_000);
    expect(woken).not.toHaveBeenCalled();
    expect(lost()).toHaveLength(0);
    expect(testDb().prepare("SELECT COUNT(*) AS n FROM healer_state WHERE key LIKE 'undelivered:%'").get()).toEqual({ n: 0 });
    expect(imessage.sendFile).toHaveBeenCalledTimes(1);
  });

  it('is told once when Messages gives up on the upload', async () => {
    await upload(STILL_UPLOADING);
    messages.state = 'failed';
    await vi.advanceTimersByTimeAsync(90_000);
    expect(woken).toHaveBeenCalledTimes(1);
    expect(woken.mock.calls[0][0].brief).toContain('report.pdf (Messages did not send it, error 25)');
    expect(imessage.sendFile).toHaveBeenCalledTimes(1);
  });

  it('is no longer asked about once Messages holds no readable row for it', async () => {
    await upload(STILL_UPLOADING);
    messages.state = 'unknown';
    await vi.advanceTimersByTimeAsync(90_000);
    messages.state = 'failed';
    await vi.advanceTimersByTimeAsync(90_000);
    expect(woken).not.toHaveBeenCalled();
  });

  it('beside a file that failed, only the failed one is told, and nothing says the other will not be sent', async () => {
    await upload(STILL_UPLOADING, NO_HELPER);
    expect(woken).toHaveBeenCalledTimes(1);
    expect(woken.mock.calls[0][0].brief).toContain('second.pdf');
    expect(woken.mock.calls[0][0].brief).not.toContain('report.pdf');
    expect(lost()).toHaveLength(0);
  });

  it('is not counted among the replies that could not be delivered', async () => {
    await upload(STILL_UPLOADING);
    vi.useRealTimers();
    imessage.sendFile.mockResolvedValue(NO_HELPER);
    const next = imessageTurn(2);
    strand();
    await next.finalize();
    await deliverDueReplies(Date.now());
    const card = testDb().prepare("SELECT value FROM healer_state WHERE key LIKE 'undelivered:%'").all() as Array<{ value: string }>;
    expect(card.map((c) => c.value.match(/\d+ repl\w+ could not/)?.[0])).toEqual(['1 reply could not']);
  });

  it('is tried once when it cannot go: the reply ends failed and the agent is told why, once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });   // a pass dates its retry from its own start, so the clock stands still
    imessage.sendFile.mockResolvedValue(NO_HELPER);
    const turn = imessageTurn();
    strand();
    await turn.finalize();
    let now = Date.now() + 1000;
    for (const wait of [30_000, 120_000, 600_000, 1_800_000, 0]) { await deliverDueReplies(now); now += wait; }
    expect(imessage.sent).toEqual([`file ${report}`]);
    expect(testDb().prepare('SELECT outcome, attempts FROM deliveries WHERE payload_json IS NOT NULL').all()).toEqual([{ outcome: 'failed', attempts: 1 }]);
    const told = plainNotice.mock.calls.map((c) => (c[0] as { brief: string }).brief).filter((b) => b.includes('did NOT reach'));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(`report.pdf (${NO_HELPER})`);
    expect(woken).not.toHaveBeenCalled();
  });
});

describe('a file the agent sent itself', () => {
  it('that Messages was still uploading and then gives up on is told to the agent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    ownSend.mockResolvedValue({ ok: false, sentFiles: [], failedFiles: [report], heldFiles: [report], textSent: false, textTimedOut: false, fileWhy: null, textWhy: null });
    await executeTool(AGENT, { id: 'call-send', name: 'imessage_send', arguments: { recipient: PERSON, message: '', attachments: [report] } });
    messages.state = 'failed';
    await vi.advanceTimersByTimeAsync(90_000);
    expect(woken).toHaveBeenCalledTimes(1);
    expect(woken.mock.calls[0][0].brief).toContain('report.pdf (Messages did not send it, error 25)');
  });
});
