// The reviewer's open_proof shows the worker's words whole, whether the engine itself took the reply or a person was
// sent it, and says so when the words are longer than one view. Real tools; only Twilio is a stand-in.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran', isRunning: () => false }) }));
vi.mock('../../../twilio/auth.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), isSmsEnabled: () => true, getTwilioCreds: () => ({ sid: 'ACfake', token: 'fake' }),
  getDefaultFromNumber: () => '+12025550119', getNumber: (n: string) => ({ number: n, smsEnabled: true }),
}));
vi.mock('../../../services/channel-safe-senders.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), getTwilioSmsSafeSenders: () => [{ name: 'A contact', address: '+12025550111' }],
}));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { deliverA2AMessage } from '../../../agent/a2a-transport.js';
import { noteHandedCredentialValues } from '../../../credentials/secret-values.js';
import { freshBoard, call, stateOf, WORKER, MAIN, PM, TASK } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';

const PERSON = '+12025550111';
const LAST = 'The last draft is about the meeting minutes.';
/** `length` characters of work, ending in LAST. */
const words = (length: number): string => 'A draft was saved for the invoices. '.repeat(400).slice(0, length - LAST.length) + LAST;

/** The engine gives the worker a task and takes this reply to it. Returns the task. */
async function engineTakes(payload: string): Promise<string> {
  freshBoard();
  const asked = await deliverA2AMessage({ intent: 'ASSIGN', threadId: 'thr-engine', requiresResponse: true, payload: 'Draft a technique for each pattern.', toAgent: WORKER, fromAgent: 'system' });
  const r = await call(WORKER, 'send_to_agent', { agent: 'system', intent: 'COMPLETE', payload, thread_id: asked.threadId });
  expect(r.isError, r.content).toBe(false);
  expect(stateOf(asked.autoCreatedTaskId)).toBe('handed_in');
  return asked.autoCreatedTaskId!;
}

const opened = async (task: string, by = PM): Promise<string> => {
  const r = await call(by, 'work_validate', { action: 'open_proof', task_id: task, item: 0 });
  expect(r.isError, r.content).toBe(false);
  return r.content;
};

describe('a reviewer reads the whole hand-in', () => {
  it('a reply of 2,000 characters the engine took is shown to its last word', async () => {
    const reply = words(2000);
    const shown = await opened(await engineTakes(reply));
    expect(shown).toContain(reply);
    expect(shown).not.toContain('[Engine note:');
  });

  it('a reply longer than one view says that it is cut, and how long it is', async () => {
    const shown = await opened(await engineTakes(words(9000)));
    expect(shown).not.toContain(LAST);
    expect(shown).toContain('the first 8192 of 9000 characters');
  });

  it('a reply of exactly one view is shown whole, with no word of a cut', async () => {
    const shown = await opened(await engineTakes(words(8192)));
    expect(shown.endsWith(LAST)).toBe(true);
  });

  it('a row that kept only the start of its words says so', async () => {
    const task = await engineTakes(words(2000));
    doneDb().prepare('UPDATE deliveries SET payload_json = NULL WHERE agent_id = ?').run(WORKER);
    expect(await opened(task)).toContain('at most the first 500 characters of this message');
  });

  it('a credential in a reply the engine took is blanked in its row and in what the reviewer reads', async () => {
    noteHandedCredentialValues(WORKER, ['hunter2-example']);
    const shown = await opened(await engineTakes(`${words(1000)} Signed in with hunter2-example.`));
    expect(shown).toContain('Signed in with <redacted-credential>.');
    expect(doneDb().prepare('SELECT payload_json FROM deliveries WHERE agent_id = ? AND payload_json IS NOT NULL').pluck().all(WORKER).join())
      .not.toContain('hunter2-example');
  });

  it('a long text to the person who asked is shown to its last word', async () => {
    freshBoard(MAIN);
    const at = Date.now() - 61_000;
    doneDb().prepare(`INSERT INTO messages (id, agent_id, lane, role, content, channel, sender_id, inbound_meta, authorized, sent_at, created_at)
      VALUES ('m-ask', ?, 'owner', 'user', 'Can you write up the drafts?', 'sms', ?, ?, 1, ?, ?)`)
      .run(MAIN, PERSON, JSON.stringify({ channel: 'sms', sender: PERSON, relation: 'known_contact', authorized: true }), at, at);
    doneDb().prepare("UPDATE work SET source_message_id = 'm-ask' WHERE id = ?").run(TASK);
    const text = words(1500);
    const twilio = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ sid: 'SM1', status: 'delivered' }));
    const sent = await call(MAIN, 'sms_send', { to: PERSON, body: text }).finally(() => twilio.mockRestore());
    expect(sent.isError, sent.content).toBe(false);
    const ref = doneDb().prepare("SELECT id FROM deliveries WHERE tool = 'sms_send'").pluck().get() as string;
    const r = await call(MAIN, 'work_update', { action: 'hand_in', task_id: TASK, outcome: 'finished', proof: [{ kind: 'delivery', ref }], note: 'The drafts were texted' });
    expect(r.isError, r.content).toBe(false);
    expect(await opened(TASK)).toContain(text);
  });

  it('a proof file longer than one view says that it is cut', async () => {
    freshBoard(MAIN);
    const file = `${process.env.DOJO_HOME}/drafts.txt`;
    const wrote = await call(MAIN, 'file_write', { path: file, content: words(9000) });
    expect(wrote.isError, wrote.content).toBe(false);
    const r = await call(MAIN, 'work_update', { action: 'hand_in', task_id: TASK, outcome: 'finished', proof: [{ kind: 'file', ref: file }], note: 'The drafts are in the file' });
    expect(r.isError, r.content).toBe(false);
    expect(await opened(TASK)).toContain('the first 8192 of 9000 bytes');
  });
});
