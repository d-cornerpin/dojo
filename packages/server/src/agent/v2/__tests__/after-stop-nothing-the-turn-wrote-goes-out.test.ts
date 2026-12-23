// The owner presses Stop while a tool runs: the words the agent wrote beside that call are neither sent nor shown
// as a reply, and the request is called off. An answer finished before the Stop still goes. Without a Stop, and on
// the next message, words go out as always.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
const onTool = vi.hoisted(() => ({ run: () => {} }));
vi.mock('../../tools/index.js', async (orig) => {
  const scripted = (await import('./helpers/scripted-turn.js')).toolsMock(await orig<object>());
  return { ...scripted, executeTool: async (...args: Parameters<typeof scripted.executeTool>) => { onTool.run(); return scripted.executeTool(...args); } };
});
/** Makes the engine send the agent back to check the board after an answer, so a Stop can land in that round. */
const claimsTheBoard = vi.hoisted(() => ({ on: false }));
vi.mock('../reply-claims.js', async (orig) => ({
  ...(await orig<object>()), askReplyClaims: async () => {},
  replyClaim: (_of: unknown, name: string) => (claimsTheBoard.on && name === 'asserts_board_state') || undefined,
}));
vi.mock('../../runtime.js', async (orig) => ({
  ...(await orig<object>()), ...(await import('./helpers/scripted-turn.js')).runtimeMock(),
}));
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { runV2Turn } from '../loop.js';
import { stopByOwner } from '../../runtime.js';
import { activeRuns, stoppedAgents, stopFencedRuns } from '../../shared-state.js';
import { recordInboundMeta } from '../inbound-channel.js';
import { runMigrations } from '../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';

const WORDS = 'I am on it, one moment.';
type Channel = 'imessage' | 'email' | 'dashboard';
const SENDER = { imessage: '+12025550142', email: 'patron@example.com', dashboard: 'owner' } as const;

const setConfig = (key: string, value: unknown): void => {
  db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
};

beforeEach(() => {
  freshDesk(runMigrations);
  db().prepare("INSERT INTO microsoft_accounts (id, kind, position, email, connected, watch_email, send_email) VALUES ('ms-agent', 'agent', 0, 'agent@example.com', 1, 1, 1)").run();
  setConfig('outlook_approved_senders_ms-agent', [{ address: SENDER.email }]);
  setConfig('imessage_approved_senders', [{ address: '+12025550100', name: 'Sam', is_primary: true }, { address: SENDER.imessage, name: 'Patron' }]);
  clearPlatformConfigCache();
  stoppedAgents.clear();
  stopFencedRuns.clear();
  onTool.run = () => {};
  claimsTheBoard.on = false;
});

function arrives(channel: Channel, id: string): void {
  const sender = SENDER[channel];
  const conversationId = resolveOrCreateConversation(AGENT, {
    channel, provider: channel === 'email' ? 'outlook' : channel === 'imessage' ? 'imessage' : null,
    counterpartyId: sender, threadRoot: channel === 'email' ? 'thread-1' : null,
  });
  insertInboundMessageIfAbsent({ id, agentId: AGENT, role: 'user', content: 'Can you look into this?', conversationId, channel, senderId: channel === 'dashboard' ? null : sender, authorized: true });
  if (channel === 'dashboard') return;
  recordInboundMeta(id, {
    channel, accountKind: 'agent', authorized: true, sender, recipientAddress: sender, relation: 'known_contact',
    ...(channel === 'email' ? { emailMessageId: `mail-${id}`, emailService: 'outlook', emailAccount: 'agent@example.com' } : { chatType: 'dm' }),
  });
}

/** Runs the waiting turn as the run does, taking the stop's fence down with it. */
async function run(): Promise<void> {
  activeRuns.add(AGENT);
  try { await runV2Turn(AGENT); } finally {
    // What the run's exit does: the stop's fence comes down with the run.
    activeRuns.delete(AGENT);
    stoppedAgents.clear();
    stopFencedRuns.clear();
  }
}

/** One turn: words beside a tool call, then nothing more; `stop` presses Stop while the tool runs. */
async function turn(channel: Channel, id: string, stop: boolean): Promise<void> {
  arrives(channel, id);
  onTool.run = stop ? () => { stopByOwner(AGENT); } : () => {};
  model.script.push({ content: WORDS, toolCalls: [{ id: `call-${id}`, name: 'time_now', arguments: {} }] });
  await run();
}

const queued = (): number => (db().prepare("SELECT count(*) AS n FROM deliveries WHERE tool = 'auto-route'").get() as { n: number }).n;
/** Rows that show the words as the agent's reply: not the tool-call row, and not the retired or working note. */
const shownReplies = (): number => (db().prepare("SELECT count(*) AS n FROM messages WHERE role = 'assistant' AND retired_at IS NULL AND content = ?").get(WORDS) as { n: number }).n;
const askStates = (): string[] => (db().prepare("SELECT state FROM work WHERE kind = 'ask' ORDER BY rowid").all() as Array<{ state: string }>).map((r) => r.state);

describe('after Stop, nothing the turn wrote goes out', () => {
  it.each(['imessage', 'email', 'dashboard'] as const)('%s: no reply is queued or shown, and the request is called off', async (channel) => {
    await turn(channel, 'in-1', true);
    expect(queued()).toBe(0);
    expect(shownReplies()).toBe(0);
    expect(askStates()).toEqual(['abandoned']);
  });

  it.each(['imessage', 'email', 'dashboard'] as const)('%s: without a Stop the words still reach the person, and after one the next message is served', async (channel) => {
    await turn(channel, 'in-1', false);
    expect(shownReplies()).toBe(1);
    expect(queued()).toBe(channel === 'dashboard' ? 0 : 1);

    await turn(channel, 'in-2', true);
    await turn(channel, 'in-3', false);
    expect(shownReplies()).toBe(2);
    expect(queued()).toBe(channel === 'dashboard' ? 0 : 2);
  });

  const ANSWER = 'Your dentist visit is set for Friday at 3.';
  const queuedTexts = (): string[] => (db().prepare("SELECT json_extract(payload_json, '$.text') AS text FROM deliveries WHERE tool = 'auto-route'").all() as Array<{ text: string }>).map((r) => r.text);

  it.each(['imessage', 'email'] as const)('%s: an answer finished before a Stop in the check round\'s tool still goes', async (channel) => {
    arrives(channel, 'in-1');
    claimsTheBoard.on = true;
    model.script.push({ content: ANSWER }, { toolCalls: [{ id: 'check', name: 'time_now', arguments: {} }] });
    onTool.run = () => { stopByOwner(AGENT); };
    await run();
    expect(queuedTexts()).toEqual([ANSWER]);
  });

  it.each(['imessage', 'email'] as const)('%s: an answer finished before a Stop in the check round\'s model call still goes', async (channel) => {
    arrives(channel, 'in-1');
    claimsTheBoard.on = true;
    model.script.push({ content: ANSWER }, { content: 'All checked.', during: () => { stopByOwner(AGENT); } });
    await run();
    expect(queuedTexts()).toEqual([ANSWER]);
  });
});
