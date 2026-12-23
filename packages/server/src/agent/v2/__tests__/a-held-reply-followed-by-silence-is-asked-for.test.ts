// A reply check held the agent's reply, so the person has nothing: silence after it is no answer, by mail either.
import { describe, it, expect, beforeEach, vi } from 'vitest';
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
import { turnContext } from '../../turn-context.js';
import { recordInboundMeta } from '../inbound-channel.js';
import { runMigrations } from '../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { AGENT, cards, db, forcedCalls, freshDesk, model } from './helpers/scripted-turn.js';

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

type Channel = 'imessage' | 'email';
/** One message from an approved contact, stored with the routing facts its watcher stamps, then the turn. */
async function turn(channel: Channel, script: typeof model.script): Promise<void> {
  const mail = channel === 'email';
  const sender = mail ? 'patron@example.com' : '+12025550142';
  const conversationId = resolveOrCreateConversation(AGENT, { channel, provider: mail ? 'outlook' : 'imessage', counterpartyId: sender, threadRoot: mail ? 'thread-1' : null });
  insertInboundMessageIfAbsent({ id: 'in-1', agentId: AGENT, role: 'user', content: 'Which colour should the door be?', conversationId, channel, senderId: sender, authorized: true });
  recordInboundMeta('in-1', { channel, accountKind: 'agent', authorized: true, sender, recipientAddress: sender, relation: 'known_contact',
    ...(mail ? { emailMessageId: 'mail-1', emailService: 'outlook', emailAccount: 'agent@example.com' } : { chatType: 'dm' }) });
  model.script.push(...script);
  await runV2Turn(AGENT);
}
/** The words queued to the contact, in order. */
const sent = (): string[] => (db().prepare("SELECT json_extract(payload_json, '$.text') AS t FROM deliveries WHERE tool IN ('auto-route', 'engine-ack') AND channel <> 'dashboard' ORDER BY rowid")
  .all() as Array<{ t: string }>).map((r) => r.t);
const askState = (): string => (db().prepare("SELECT state FROM work WHERE kind = 'ask'").get() as { state: string }).state;
const call = (name: string) => ({ id: `c-${name}`, name, arguments: { path: '/tmp/a.md' } });
const CHOICES = 'Do you want red, green, or blue?';
const SILENCE = { content: '[no-reply]' };
const ANSWER = 'My pick: green.';

describe.each(['imessage', 'email'] as const)('a held reply, by %s', (channel) => {
  it.each([['[no-reply]', SILENCE], ['nothing', {}]])('then %s: the reply is required once and sent once', async (_name, silent) => {
    await turn(channel, [{ content: CHOICES }, silent, ...(silent === SILENCE ? [] : [{}]), { content: ANSWER }]);
    expect(sent()).toEqual([ANSWER]);
    expect(forcedCalls()).toBe(1);
  });

  it('then nothing even when asked: the request stays owed and the owner is told', async () => {
    await turn(channel, [{ content: CHOICES }, SILENCE, SILENCE]);
    expect(sent()).toEqual([]);
    expect(askState()).toBe('blocked');
    expect(cards()).toHaveLength(1);
  });

  const READING = { content: 'Reading the page.', toolCalls: [call('file_read')] };
  it.each([['an earlier', [READING, { content: CHOICES }]], ['a later', [{ content: CHOICES }, READING]]])('words beside %s tool call do not go out in its place', async (_name, opening) => {
    await turn(channel, [...opening, SILENCE, { content: ANSWER }]);
    expect(sent()).toEqual([ANSWER]);
  });

  it('the agent is shown the reply nobody received, word for word', async () => {
    let shown = '';
    await turn(channel, [{ content: CHOICES }, { content: ANSWER, during: () => {
      shown = turnContext(AGENT)!.state!.steerQueue.fired.map((e) => e.content).join('\n'); } }]);
    expect(shown).toContain(`nobody has received this reply you just wrote: "${CHOICES}"`);
    expect(sent()).toEqual([ANSWER]);
  });
});

it('a mail the agent never answered at all still closes in silence', async () => {
  await turn('email', [SILENCE]);
  expect([askState(), forcedCalls(), cards().length]).toEqual(['abandoned', 0, 0]);
});
