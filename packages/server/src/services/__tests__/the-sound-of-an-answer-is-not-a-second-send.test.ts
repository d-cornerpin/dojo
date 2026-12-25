// A spoken answer is the sound of the answer on the dashboard: it is one thing brought to the owner, and the text
// sent to him before it is still the message his "yes" is read against.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
await scratchDojo('spoken');
const { openTurnContext } = await import('../../agent/turn-context.js');
const { getDb } = await import('../../db/connection.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { conversationFor, recordDelivery } = await import('../../agent/v2/deliveries.js');
const { recordDashboardDelivery } = await import('../../agent/v2/outbound.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { readDeliveriesLaneRows } = await import('../../memory/deliveries-lane.js');
const { raisedLines } = await import('../raise/raises.js');

const OWNER = '+15550009999';

describe('a spoken answer on a turn no message of the owner started', () => {
  it('is one line of what was brought to him, and his earlier text is still quoted', () => {
    const setConfig = getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)');
    setConfig.run('owner_name', 'Robin');
    setConfig.run('imessage_approved_senders', JSON.stringify([{ address: OWNER, name: 'Robin', is_primary: true, sharing_level: 'open_book' }]));
    clearPlatformConfigCache();
    for (const turn of [4, 5]) {
      getDb().prepare(
        `INSERT INTO turns (agent_id, turn_number, kind, subject_kind, source_message_id, answered, effectful_calls, started_at)
         VALUES (?, ?, NULL, 'none', NULL, 0, 0, datetime('now'))`,
      ).run(MAIN, turn);
    }
    recordDelivery({ agentId: MAIN, turnNumber: 4, tool: 'imessage_send', channel: 'imessage', recipientId: OWNER, outcome: 'delivered' });

    openTurnContext(MAIN).turnNumber = 5;
    const conversationId = conversationFor({ agentId: MAIN, tool: 'raise', channel: 'dashboard', outcome: 'delivered' }) as string;
    const id = insertMessage({ agentId: MAIN, role: 'assistant', content: 'The shoot moved up.', conversationId, turnNumber: 5 }).id;
    recordDashboardDelivery({ type: 'chat:message', agentId: MAIN, message: { id, role: 'assistant' }, row: { lane: 'owner' } } as never);
    getDb().prepare('UPDATE turns SET answer_message_id = ? WHERE agent_id = ? AND turn_number = 5').run(id, MAIN);
    recordDelivery({ agentId: MAIN, turnNumber: 5, tool: 'speech-out', channel: 'voice', recipientId: 'owner', messageId: id, outcome: 'delivered' });

    const lines = raisedLines(MAIN, Date.now() - 3_600_000, 5);
    expect(lines.map((l) => l.replace(/^.*? by /, ''))).toEqual([
      expect.stringContaining('sent with dashboard'), expect.stringContaining('sent with imessage_send'),
    ]);
    const quoted = readDeliveriesLaneRows({
      agentId: MAIN, conversationId: null, counterpartyName: 'Robin', recipientHints: [], ownerTurn: true, alreadyVisible: () => false,
    });
    expect(quoted.map((r) => r.tool)).toEqual(['imessage_send']);
  });
});
