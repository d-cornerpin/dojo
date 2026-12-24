// A person's text served by the real turn loop. A turn that takes hours, with tools, a slow model and a second text from
// the person meanwhile, ends in its answer and no failure line; a turn that really ends empty sends one.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/scripted-turn.js')).toolsMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));

import { runV2Turn } from '../loop.js';
import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';

const PERSON = '+12025550100';
function texts(id: string, content: string): void {
  db().prepare("INSERT OR IGNORE INTO conversations (id, agent_id, channel, provider, counterparty_id) VALUES ('conv-1', ?, 'imessage', 'imessage', ?)").run(AGENT, PERSON);
  insertMessage({ id, agentId: AGENT, role: 'user', content, channel: 'imessage', senderId: PERSON, conversationId: 'conv-1',
    inboundMeta: JSON.stringify({ channel: 'imessage', sender: PERSON, recipientAddress: PERSON, relation: 'known_contact', chatType: 'dm', authorized: true }) });
}
const lines = (): string[] => (db().prepare("SELECT json_extract(payload_json, '$.text') AS text FROM deliveries WHERE tool = 'gave-up'").all() as Array<{ text: string }>).map((r) => r.text);
const hours = (n: number) => (): void => { vi.setSystemTime(Date.now() + n * 3_600_000); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1_900_000_000_000 });
  freshDesk(runMigrations);
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)").run(JSON.stringify([PERSON]));
  texts('m-1', 'Compare the three quotes and tell me which to take');
});
afterEach(() => vi.useRealTimers());

describe('one long turn sends no failure line', () => {
  it('hours of slow model calls and tools, and the person writing again: the answer goes, no failure line', async () => {
    const call = (id: string) => [{ id, name: 'web_search', arguments: { query: `quotes ${id}` } }];
    model.script.push(
      { toolCalls: call('a'), during: hours(3) },
      { toolCalls: call('b'), during: () => { hours(5)(); texts('m-2', 'Any news?'); expect(lines()).toEqual([]); } },
      { content: 'Take the second quote: it is the cheapest and covers the whole roof.', during: hours(4) },
    );
    // Each turn that passes its checkpoint parks the job; the next one goes on with it.
    for (let turn = 0; turn < 8 && model.script.length > 0; turn++) { await runV2Turn(AGENT); expect(lines(), `after turn ${turn + 1}`).toEqual([]); }
    expect(model.script, 'every scripted call was made').toHaveLength(0);
    expect(db().prepare("SELECT 1 FROM deliveries WHERE tool = 'auto-route' AND payload_json LIKE '%second quote%'").all(), 'the answer went').toHaveLength(1);
  });

  it('a turn that stays empty although asked for the reply once more: one line', async () => {
    await runV2Turn(AGENT);
    expect(lines()).toEqual([expect.stringMatching(/^Dojo: Desk couldn't answer your message/)]);
  });
});
