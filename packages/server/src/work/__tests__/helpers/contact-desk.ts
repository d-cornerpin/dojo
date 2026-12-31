// Real turns of the main agent for approved contacts and other agents: the model is scripted, and the bridge's receipts are
// delivered by the test. The importing file mocks the desk (see any file that uses this).
import { expect } from 'vitest';
import { runV2Turn } from '../../../agent/v2/loop.js';
import { installJudgment } from '../../../agent/decision-hooks.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { runMigrations } from '../../../db/migrations.js';
import { resolvePendingDelivery } from '../../../agent/v2/deliveries.js';
import { AGENT, db, freshDesk, model } from '../../../agent/v2/__tests__/helpers/scripted-turn.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { listActivity } from '../../../services/activity.js';
import { insertInboundMessageIfAbsent } from '../../ask-title.js';

export const OWNER_PHONE = '+15550100001', FIRST = '+15550100002', SECOND = '+15550100003';
export const WAITING = 'I could not find it. I asked the owner.';
let calls = 0;

export function openDesk(): void {
  installJudgment(async () => null);
  freshDesk(runMigrations);
  db().pragma('foreign_keys = ON');
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER_PHONE, name: 'Owner', is_primary: true }, { address: FIRST, name: 'First' }, { address: SECOND, name: 'Second' }]));
  clearPlatformConfigCache();
}

type Step = typeof model.script[number];
export const call = (name: string, args: Record<string, unknown>) => ({ toolCalls: [{ id: `c${++calls}`, name, arguments: args }] });
export const assign = (title: string, more = {}) => call('work_open', { kind: 'task', assigned_to: 'user', title, ...more });
export const raise = (message: string, more: Record<string, unknown> = { needs_reply: true }, topic = message) =>
  call('raise', { topic, why: 'A contact asked', decision: 'tell', channel: 'dashboard', message, ...more });
export const together = (...steps: Step[]): Step => ({ toolCalls: steps.flatMap((s) => s.toolCalls ?? []) });
export const turn = async (...steps: Step[]): Promise<void> => { model.script.push(...steps); await runV2Turn(AGENT); };

export function writes(id: string, words: string, from = FIRST): void {
  insertInboundMessageIfAbsent({ id, agentId: AGENT, role: 'user', content: words, channel: 'imessage', senderId: from, authorized: true,
    inboundMeta: JSON.stringify({ channel: 'imessage', sender: from, recipientAddress: from, chatType: 'dm', accountKind: 'agent', authorized: true, relation: from === OWNER_PHONE ? 'owner' : 'known_contact' }),
    conversationId: resolveOrCreateConversation(AGENT, { channel: 'imessage', provider: null, counterpartyId: from, threadRoot: null }) } as never);
}
export function agentAsks(id: string, name: string): void {
  db().prepare("INSERT INTO agents (id, name, model_id, status, config, classification) VALUES (?, ?, 'm', 'idle', '{}', 'ronin')").run(id, name);
  insertInboundMessageIfAbsent({ id: `a2a-${id}`, agentId: AGENT, role: 'user', lane: 'a2a', content: `[A2A:QUESTION thread:thread-${id} from:${name}] what was the total?`,
    sourceAgentId: id, a2aThreadId: `thread-${id}`, a2aIntent: 'QUESTION', a2aRequiresResponse: true } as never);
}
/** Desk hands a question on to a helper; `helperAnswers` brings the result back on that thread. */
export const askHelper = (): Step => {
  db().prepare("INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('helper', 'Helper Desk', 'm', 'idle', '{}', 'ronin')").run();
  return call('send_to_agent', { agent: 'helper', payload: 'Which days are free?', intent: 'QUESTION' });
};
export function helperAnswers(): void {
  const thread = db().prepare("SELECT root_id FROM work WHERE root_kind = 'a2a_thread' AND assignee_agent = 'helper'").pluck().get() as string;
  insertInboundMessageIfAbsent({ id: 'helper-answer', agentId: AGENT, role: 'user', lane: 'a2a', content: `[A2A:ANSWER thread:${thread.slice(0, 8)} from:Helper Desk] Two days are free.`,
    sourceAgentId: 'helper', a2aThreadId: thread, a2aIntent: 'ANSWER', a2aRequiresResponse: true } as never);
}
export const answerAgent = (id: string) => call('send_to_agent', { agent: id, message: WAITING, intent: 'ANSWER', thread_id: `thread-${id}` });
/** His words, always later than what the turn before asked him. */
export const ownerSays = async (words: string, replyTo?: string): Promise<string> => {
  await new Promise((r) => setTimeout(r, 5));
  const said = await submitUserMessage(AGENT, words, undefined, null, undefined, replyTo);
  expect(said.ok).toBe(true);
  return db().prepare("SELECT id FROM messages WHERE role = 'user' ORDER BY seq DESC LIMIT 1").pluck().get() as string;
};

export function deliverAll(): void {
  for (const id of db().prepare("SELECT id FROM deliveries WHERE tool = 'auto-route' AND outcome = 'pending' ORDER BY rowid").pluck().all() as string[]) resolvePendingDelivery(id, { outcome: 'delivered' });
}
export const yours = () => listActivity({ filter: 'yours', q: '', before: null }).items;
export const asked = (): string[] => yours().flatMap((i) => i.asks!.questions);
export const requestState = (id: string) => db().prepare("SELECT state FROM work WHERE kind = 'ask' AND root_id = ?").pluck().get(id);
export const results = () => db().prepare("SELECT content FROM messages WHERE role = 'tool' ORDER BY seq").pluck().all() as string[];
export const count = (from: string) => db().prepare(`SELECT COUNT(*) FROM ${from}`).pluck().get() as number;
