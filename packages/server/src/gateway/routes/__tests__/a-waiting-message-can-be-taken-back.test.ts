// The owner takes back a message he sent while the agent was busy: before the agent starts on it the press ends
// its waiting ask, the bubble stays marked, and once the agent has started on it the press says so.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'queued' }) }));
vi.mock('../../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { runMigrations } from '../../../db/migrations.js';
import { chatRouter, submitUserMessage } from '../chat.js';
import { askIdForMessage, claimAsk } from '../../../work/store.js';
import { insertMessageIfAbsent } from '../../../memory/message-store.js';
import { pendingWakeups, queuedRunWaiters } from '../../../agent/shared-state.js';
import { getWaitingHumanConversations } from '../../../agent/v2/counterparty.js';

const takeBack = (agentId: string, messageId: string) =>
  chatRouter.request(`/${agentId}/messages/${messageId}/take-back`, { method: 'POST' });
const askState = (messageId: string): string | undefined =>
  (mockDb.current!.prepare('SELECT state FROM work WHERE id = ?').get(askIdForMessage(messageId)) as { state: string } | undefined)?.state;
/** The served shape of one message row, through the list route's own mapper. */
const served = async (messageId: string): Promise<Record<string, unknown> | undefined> => {
  const body = await chatRouter.request('/main/messages').json() as { ok: boolean; data: Array<Record<string, unknown>> };
  return body.data.find((m) => m.id === messageId);
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES ('main', 'Main', 'idle', '{}')").run();
  pendingWakeups.clear();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a waiting message can be taken back', () => {
  it('a take-back before the agent starts ends the ask, keeps the row marked, and starts no empty turn', async () => {
    const res = await submitUserMessage('main', 'hello');
    expect(res.ok).toBe(true);
    pendingWakeups.add('main');

    const r = await takeBack('main', res.messageId!);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, data: { messageId: res.messageId } });
    expect(askState(res.messageId!)).toBe('abandoned');
    expect(mockDb.current!.prepare('SELECT id FROM messages WHERE id = ?').get(res.messageId!)).toBeTruthy();
    expect((await served(res.messageId!))?.calledOff).toBe(true);
    expect(getWaitingHumanConversations('main').some((c) => c.latest.id === res.messageId)).toBe(false);
    expect(pendingWakeups.has('main')).toBe(false);
  });

  it('whoever waits for the turn that will not run hears so', async () => {
    const res = await submitUserMessage('main', 'hello');
    const heard: string[] = [];
    pendingWakeups.add('main');
    queuedRunWaiters.set('main', [(o) => heard.push(o)]);
    await takeBack('main', res.messageId!);
    expect(heard).toEqual(['not-run']);
  });

  it('a second press answers taken back again', async () => {
    const res = await submitUserMessage('main', 'hello');
    expect((await takeBack('main', res.messageId!)).status).toBe(200);

    const second = await takeBack('main', res.messageId!);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, data: { messageId: res.messageId } });
    expect(askState(res.messageId!)).toBe('abandoned');
  });

  it('a message the agent has claimed says started and is not marked', async () => {
    const res = await submitUserMessage('main', 'hello');
    expect(claimAsk(askIdForMessage(res.messageId!), 'main').kind).toBe('applied');

    expect((await takeBack('main', res.messageId!)).status).toBe(409);
    expect((await served(res.messageId!))?.calledOff).toBeUndefined();
    expect(askState(res.messageId!)).toBe('claimed');
  });

  it('another agent\'s route with this message id is not found', async () => {
    const res = await submitUserMessage('main', 'hello');
    const r = await takeBack('agent-other', res.messageId!);
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ ok: false, error: 'Message not found' });
  });

  it('an unknown message id and an assistant message are not found', async () => {
    insertMessageIfAbsent({ id: 'a-1', agentId: 'main', role: 'assistant', content: 'The venue is free.' });
    for (const id of ['m-unknown', 'a-1']) {
      const r = await takeBack('main', id);
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({ ok: false, error: 'Message not found' });
    }
  });

  it('the wake stays while a second owed message remains', async () => {
    const first = await submitUserMessage('main', 'hello');
    await submitUserMessage('main', 'and again');
    pendingWakeups.add('main');

    expect((await takeBack('main', first.messageId!)).status).toBe(200);
    expect(pendingWakeups.has('main')).toBe(true);
  });
});
