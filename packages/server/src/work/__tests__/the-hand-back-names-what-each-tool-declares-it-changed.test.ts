// A handed-back turn is told what it already changed by what each tool declares, never by the words in its name:
// a finished to-do and a merged PDF are named, a look for an update and a fetched copy are not.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(), getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { askIdForMessage, claimAsk } from '../store.js';
import { recordHandBack, handBackFactsFor } from '../hand-back-facts.js';
import { insertMessage, insertMessageIfAbsent } from '../../memory/message-store.js';

const AGENT = 'worker';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Worker', 'idle', '1970-01-01')").run(AGENT);
  mockDb.current.prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-1', ?, 'dashboard', 'owner')").run(AGENT);
  insertMessage({ id: 'm-1', agentId: AGENT, role: 'user', content: 'tidy my list', lane: 'owner', channel: 'dashboard',
    senderId: 'owner', authorized: true, conversationId: 'conv-1', inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }) } as never);
  claimAsk(askIdForMessage('m-1'), AGENT);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

/** What the next turn is told after turn 7 finished this one call and died. */
function toldAfter(name: string, input: Record<string, unknown>): string {
  insertMessageIfAbsent({ id: 'call', agentId: AGENT, role: 'assistant', turnNumber: 7, content: JSON.stringify([{ type: 'tool_use', id: 'c1', name, input }]) } as never);
  insertMessageIfAbsent({ id: 'result', agentId: AGENT, role: 'tool', turnNumber: 7, content: JSON.stringify([{ type: 'tool_result', tool_use_id: 'c1', content: 'ok' }]) } as never);
  recordHandBack({ id: askIdForMessage('m-1'), agent_id: AGENT, turn_number: 7, effectful_calls: 0 }, 'boot reconciliation');
  return handBackFactsFor(askIdForMessage('m-1'))!;
}

describe('the hand-back names what each tool declares it changed', () => {
  it.each([
    ['tasks_complete', { task_id: 't' }],
    ['user_contacts_delete', { contact_id: 'c' }],
    ['pdf_merge', { input_paths: ['a.pdf', 'b.pdf'] }],
    ['office_delete_slide', { file_id: 'f', position: 1 }],
    ['set_voice', { voice: 'x' }],
    ['file_patch', { path: '/tmp/a.txt', patches: [] }],
    ['exec', { argv: ['ls'] }],
    ['work_open', { what: 'call the plumber', when: 'tomorrow 9am' }],
  ])('%s is told as done', (name, input) => {
    expect(toldAfter(name, input)).toContain(`(1) ${name} `);
  });

  it.each([
    ['check_for_update', {}],
    ['file_patch', { path: '/tmp/a.txt', patches: [], dry_run: true }],
    ['calendar_share_invites_ms', {}],
    ['gmail_read_attachment', { message_id: 'm', attachment_id: 'a' }],
    ['send_to_agent', { agent: 'helper', message: 'hi' }],
    ['work_open', { kind: 'task', title: 'plan' }],
  ])('%s changed nothing that must not be repeated', (name, input) => {
    expect(toldAfter(name, input)).not.toContain('What that turn did');
  });
});
