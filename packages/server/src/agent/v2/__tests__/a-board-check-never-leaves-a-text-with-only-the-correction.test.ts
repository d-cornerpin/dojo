// By text the first answer has not left when the board check asks: a wrong line is answered with the whole reply again.
import { it, expect, beforeEach, vi } from 'vitest';
vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/scripted-turn.js')).toolsMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { runV2Turn } from '../loop.js';
import { recordInboundMeta } from '../inbound-channel.js';
import { runMigrations } from '../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';
import { installJudgment } from '../../decision-hooks.js';

const setConfig = (key: string, value: unknown): void => {
  db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
};
beforeEach(() => {
  freshDesk(runMigrations);
  db().prepare("INSERT INTO microsoft_accounts (id, kind, position, email, connected, watch_email, send_email) VALUES ('ms-agent', 'agent', 0, 'agent@example.com', 1, 1, 1)").run();
  setConfig('outlook_approved_senders_ms-agent', [{ address: 'patron@example.com' }]);
  setConfig('imessage_approved_senders', [{ address: '+12025550100', name: 'Sam', is_primary: true }, { address: '+12025550142', name: 'Patron' }]);
  clearPlatformConfigCache();
});

/** One iMessage from an approved contact, stored with the routing facts its watcher stamps, then the turn. */
async function turn(script: typeof model.script): Promise<void> {
  const sender = '+12025550142';
  const conversationId = resolveOrCreateConversation(AGENT, { channel: 'imessage', provider: 'imessage', counterpartyId: sender, threadRoot: null });
  insertInboundMessageIfAbsent({ id: 'in-1', agentId: AGENT, role: 'user', content: 'Which colour should the door be?', conversationId, channel: 'imessage', senderId: sender, authorized: true });
  recordInboundMeta('in-1', { channel: 'imessage', accountKind: 'agent', authorized: true, sender, recipientAddress: sender, relation: 'known_contact', chatType: 'dm' });
  model.script.push(...script);
  await runV2Turn(AGENT);
}
/** The words queued to the contact, in order. */
const sent = (): string[] => (db().prepare("SELECT json_extract(payload_json, '$.text') AS t FROM deliveries WHERE tool IN ('auto-route', 'engine-ack') AND channel <> 'dashboard' ORDER BY rowid")
  .all() as Array<{ t: string }>).map((r) => r.t);

const FIRST = '102. The check task is still parked.';
const steer = (): string => (db().prepare("SELECT content FROM messages WHERE agent_id = ? AND content LIKE '[System] Your reply told%'").get(AGENT) as { content: string }).content;
beforeEach(() => installJudgment(async (_q, { state: asked }) => ((asked as { reply?: string }).reply === FIRST ? { asserts_board_state: true } : {})));

it('asks for the complete corrected answer, and only that goes', async () => {
  await turn([{ content: FIRST }, { content: '102. The check task was closed.' }]);
  expect(steer()).toContain('write the complete corrected answer');
  expect(steer()).not.toContain('only that correction');
  expect(sent()).toEqual(['102. The check task was closed.']);
});

it('a right answer goes as written after [no-reply]', async () => {
  await turn([{ content: FIRST }, { content: '[no-reply]' }]);
  expect(sent()).toEqual([FIRST]);
});

it('a later promise: the one line about the reminder does not replace the unsent answer', async () => {
  const promise = '102. I will check back tomorrow.';
  installJudgment(async (_q, { state: asked }) => ((asked as { reply?: string }).reply === promise ? { promises_later_follow_up: true } : {}));
  await turn([{ content: promise }, { content: '102. No reminder is set, so ask me again tomorrow.' }]);
  const asked = db().prepare("SELECT content FROM messages WHERE agent_id = ? AND content LIKE '[System] Your reply to%'").get(AGENT) as { content: string };
  expect(asked.content).toContain('write the complete corrected answer');
  expect(asked.content).not.toContain('in one line');
  expect(sent()).toEqual(['102. No reminder is set, so ask me again tomorrow.']);
});
