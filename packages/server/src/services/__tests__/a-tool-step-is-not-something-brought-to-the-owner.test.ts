// The list of what the agent brought the owner holds what it told him: a dashboard row counts only when it is its
// turn's answer standing on the dashboard, never a round of tool calls or a reply that went to a contact.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const live = vi.hoisted(() => ({ bridge: false }));
vi.mock('../imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
vi.mock('../imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => true }));
// Loaded before the tool graph, or the bridge mock does not reach the capability registry.
await import('../capability-registry.js');
const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { text } = await scratchDojo('raise');
const { getDb } = await import('../../db/connection.js');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { conversationFor } = await import('../../agent/v2/deliveries.js');
const { recordDashboardDelivery } = await import('../../agent/v2/outbound.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { raisedLines } = await import('../raise/raises.js');

const PERMIT = 'Film permit for the campaign shoot must be filed';
const HOUR = 3_600_000;
const OWNER = '+15550009999';
const CONTACT = '+15550001111';

const setConfig = (key: string, value: string): void => {
  getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};
/** A turn the agent is answering, started by no row of the owner's. */
const openTurn = (turnNumber: number): void => {
  openTurnContext(MAIN).turnNumber = turnNumber;
  getDb().prepare(
    `INSERT INTO turns (agent_id, turn_number, kind, subject_kind, source_message_id, answered, effectful_calls, started_at)
     VALUES (?, ?, NULL, 'none', NULL, 0, 0, datetime('now'))`,
  ).run(MAIN, turnNumber);
};
const conversation = (channel: 'dashboard' | 'imessage'): string => conversationFor({
  agentId: MAIN, tool: 'raise', channel, recipientId: channel === 'imessage' ? CONTACT : undefined, outcome: 'delivered',
}) as string;
/** One assistant row the agent writes, put through the dashboard door as the broadcast seam does. */
const wrote = (turnNumber: number, conversationId: string, content: string): string => {
  const id = insertMessage({ agentId: MAIN, role: 'assistant', content, conversationId, turnNumber }).id;
  recordDashboardDelivery({ type: 'chat:message', agentId: MAIN, message: { id, role: 'assistant' }, row: { lane: 'owner' } } as never);
  return id;
};
const answers = (turnNumber: number, messageId: string): void => {
  getDb().prepare('UPDATE turns SET answer_message_id = ? WHERE agent_id = ? AND turn_number = ?').run(messageId, MAIN, turnNumber);
};

beforeEach(() => {
  for (const table of ['raises', 'deliveries', 'messages', 'turns']) getDb().prepare(`DELETE FROM ${table}`).run();
  setConfig('owner_name', 'Owner');
  setConfig('imessage_approved_senders', JSON.stringify([
    { address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' },
    { address: CONTACT, name: 'Coordinator', is_primary: false, sharing_level: 'project_only' },
  ]));
  clearPlatformConfigCache();
  live.bridge = true;
});

afterEach(() => { endTurnContext(MAIN); });

describe('a tool step is not something brought to the owner', () => {
  it('a turn of tool rounds and a reply to a contact leaves the tell as the one line', async () => {
    openTurn(5);
    await text(MAIN, 'raise', { decision: 'tell', channel: 'imessage', topic: PERMIT, why: 'the clerk asked' });
    getDb().prepare(
      `INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome)
       VALUES ('d1', ?, 5, 'imessage_send', 'imessage', ?, 'delivered')`,
    ).run(MAIN, OWNER);
    const dashboard = conversation('dashboard');
    for (let i = 0; i < 6; i++) wrote(5, dashboard, `tool round ${i}`);
    answers(5, wrote(5, conversation('imessage'), 'I have passed it on.'));
    const lines = raisedLines(MAIN, Date.now() - HOUR, 5);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(PERMIT);
  });

  it('the answer of a turn no person started, standing on the dashboard, is still a line', () => {
    openTurn(6);
    answers(6, wrote(6, conversation('dashboard'), 'The shoot moved up.'));
    const lines = raisedLines(MAIN, Date.now() - HOUR, 5);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('sent with dashboard');
  });
});
