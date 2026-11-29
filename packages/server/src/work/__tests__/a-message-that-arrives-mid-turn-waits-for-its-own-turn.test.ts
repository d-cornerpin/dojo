// A message the owner sends while a turn works waits for its own turn (description 6.2.2, 6.8.9, 6.8.10): the running
// turn's view never presents it as the message the work is answering, it is quoted once in his own words (on the dashboard
// and on the bridged channels, whose rows open with a `[SOURCE: ...]` header), and the prompt ahead of the history is unchanged.
import { describe, it, expect, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
const callModelSpy = vi.fn();
const handleMessageSpy = vi.fn();
const loggerErrorSpy = vi.fn();
/** The size of the world: the model's window and how much a read returns (a clause may shrink the window to force a trim). */
const world = vi.hoisted(() => ({ window: 200000, pad: 20 }));

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-mid-turn-arrival', 'dojo.db'),
  };
});
// THE REAL BROADCAST: the websocket is the dashboard's delivery DOOR (`agent/v2/outbound.ts`
// `recordDashboardDelivery` runs inside it), and an ask closes only on a recorded delivery. A
// stubbed broadcast leaves every answered ask open, and the engine then re-serves the oldest
// one: a world no box is ever in. With no client connected the send itself is a no-op.
vi.mock('../../gateway/ws.js', async () => vi.importActual('../../gateway/ws.js'));
vi.mock('../../agent/model.js', async () => {
  const actual = await vi.importActual<typeof import('../../agent/model.js')>('../../agent/model.js');
  return { ...actual, callModel: (...args: unknown[]) => callModelSpy(...args), getContextWindow: () => world.window };
});
// THE TOOL DOOR: the tracker family and the A2A send run for real; a read returns a canned page.
vi.mock('../../agent/tools/index.js', async () => {
  const actual = await vi.importActual<typeof import('../../agent/tools/index.js')>('../../agent/tools/index.js');
  const { classifyToolResult } = await vi.importActual<typeof import('../../agent/tool-outcome.js')>('../../agent/tool-outcome.js');
  return {
    ...actual,
    executeTool: async (agentId: string, tc: { id: string; name: string; arguments: Record<string, unknown> }) => {
      if (tc.name.startsWith('work_') || tc.name === 'send_to_agent') return actual.executeTool(agentId, tc as never);
      return classifyToolResult({
        toolCallId: tc.id, name: tc.name,
        content: `page ${String(tc.arguments.path ?? tc.id)}: ${'ledger line '.repeat(world.pad)}`,
      } as never);
    },
    getFilteredTools: () => [],
  };
});
vi.mock('../../agent/runtime.js', () => ({
  injectAttachmentBlocks: vi.fn(),
  enforceModelCapabilities: () => ({ useTools: true }),
  getAgentRuntime: () => ({ handleMessage: (...args: unknown[]) => handleMessageSpy(...args) }),
  clearConsumedOneShotFlags: vi.fn(),
}));
vi.mock('../../agent/pending-attachments.js', () => ({
  drainPendingAttachments: () => [],
  drainPendingAttachmentsWithCaptions: async () => [],
  queuePendingAttachments: vi.fn(),
  queueScreenChip: vi.fn(),
  queueCanvasDoc: vi.fn(),
}));
vi.mock('../../costs/tracker.js', () => ({ recordCost: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ queueEmbedding: vi.fn() }));
vi.mock('../../services/imessage-bridge.js', () => ({
  isAwaitingIMResponse: () => false,
  clearIMResponseFlag: vi.fn(),
  getPendingIMSenderRaw: () => null,
  parseSafeSenders: () => [],
  stripSystemTags: (s: string) => s,
  sendIMessageWithAttachment: vi.fn(),
  addressesMatch: (a: string, b: string) => a === b,
  getInboundSenderFor: () => null,
  sendAlert: vi.fn(),
}));
vi.mock('../../memory/compaction.js', async () => {
  const actual = await vi.importActual<typeof import('../../memory/compaction.js')>('../../memory/compaction.js');
  return {
    ...actual,
    checkAndCompact: () => Promise.resolve({ leafCreated: 0, tokensReclaimed: 0 }),
    estimateAssembledTokens: () => ({
      total: 1000, summaryTokens: 0, freshTailTokens: 1000, briefTokens: 0, freshTailCount: 1, summaryCount: 0,
    }),
  };
});
vi.mock('../../config/platform.js', () => ({
  clearPlatformConfigCache: vi.fn(),
  getOwnerName: () => 'TestOwner',
  getPrimaryAgentId: () => 'primary',
  getPrimaryAgentName: () => 'Primary',
  getPMAgentId: () => 'pm',
  getPMAgentName: () => 'PM',
  getTrainerAgentId: () => 'trainer',
  getTrainerAgentName: () => 'Trainer',
  isSetupCompleted: () => true,
  setPlatformConfig: vi.fn(),
  isPrimaryAgent: (id: string) => id === 'primary',
  isPMAgent: (id: string) => id === 'pm',
  isTrainerAgent: (id: string) => id === 'trainer',
  getHealerAgentId: () => 'healer',
  getHealerAgentName: () => 'Healer',
  isHealerAgent: (id: string) => id === 'healer',
  getDreamerAgentId: () => 'dreamer',
  getDreamerAgentName: () => 'Dreamer',
  isDreamerAgent: (id: string) => id === 'dreamer',
  HOUSEHOLD_AGENT_IDS_KEY: 'household_agent_ids',
  getHouseholdAgentIds: () => [],
  isPermanentAgent: (id: string) => id === 'primary' || id === 'dreamer',
  isSystemServiceAgent: () => false,
  getSystemServiceAgentIds: () => [],
  getDashboardHiddenAgentIds: () => new Set<string>(),
  isDashboardHiddenAgent: () => false,
}));
vi.mock('../../agent/spawner.js', () => ({ checkTimeouts: vi.fn() }));
vi.mock('../../healer/injury-recovery.js', () => ({
  onAgentInjured: vi.fn(), onAgentRecovered: vi.fn(), rehydrateInjuredAgents: vi.fn(),
}));
vi.mock('../../vault/maintenance.js', () => ({
  isContextOverflowError: () => false,
  recoverDreamerFromContextOverflow: async () => false,
}));
vi.mock('../../services/capabilities.js', () => ({
  removeCapability: vi.fn(),
  getModelCapabilities: () => ['tools'],
}));
vi.mock('../../services/presence.js', () => ({
  getPresence: () => 'present',
  maybeForwardToImessage: vi.fn(),
  isImessageConfigured: () => false,
  isImessageEnabled: () => false,
  setPresence: vi.fn(),
}));
vi.mock('../../router/scorer.js', () => ({
  scoreQuery: () => ({ tier: 'standard', scores: [], rawScore: 0, confidence: 0.5, latencyMs: 0 }),
}));
vi.mock('../../router/selector.js', () => ({
  selectModel: vi.fn(), logRouterDecision: vi.fn(), getSystemModel: () => null,
}));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: (...a: unknown[]) => loggerErrorSpy(...a) }),
  setLogLevel: vi.fn(),
  setLogBroadcast: vi.fn(),
  readLogEntries: () => [],
}));

import { runV2Turn } from '../../agent/v2/loop.js';
import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { stoppedAgents, pendingWakeups } from '../../agent/shared-state.js';

const AGENT = 'primary';
const ASK = 'Please read the five riddle pages and tell me the prize word.';
const LATER = 'How is it going over there?';
const LABEL = '(the message this work is answering)';

let image: Buffer | null = null;
function freshWorld(ch: Channel): void {
  if (!image) { const s = new Database(':memory:'); mockDb.current = s; runMigrations(); image = s.serialize(); s.close(); }
  mockDb.current?.close();
  const db = new Database(image);
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('test-model', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config, classification) VALUES (?, 'Primary', 'test-model', 'idle', '{}', 'sensei')").run(AGENT);
  const [channel, provider, party] = CHANNELS[ch].conv;
  db.prepare("INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at) VALUES ('conv-1', ?, ?, ?, ?, datetime('now'))").run(AGENT, channel, provider, party);
  callModelSpy.mockReset();
  stoppedAgents.clear();
  pendingWakeups.clear();
}
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const OWNER_NUMBER = '+12025550142';
/** How each channel stores the owner's words: the dashboard as typed, a bridge under its `[SOURCE: ...]` header. */
const CHANNELS = {
  dashboard: { conv: ['dashboard', null, 'owner'], sender: 'owner', meta: { channel: 'dashboard', relation: 'owner' }, stored: (w: string) => w },
  imessage: { conv: ['imessage', 'imessage', OWNER_NUMBER], sender: OWNER_NUMBER,
    meta: { channel: 'imessage', relation: 'owner', authorized: true, sender: OWNER_NUMBER, recipientAddress: OWNER_NUMBER, chatType: 'dm' },
    stored: (w: string) => `[SOURCE: IMESSAGE FROM Owner (${OWNER_NUMBER}) - this person texted YOUR OWN iMessage account. To end quietly write [no-reply]. Respond to THIS topic only.] ${w}` },
  sms: { conv: ['sms', 'twilio', OWNER_NUMBER], sender: OWNER_NUMBER,
    meta: { channel: 'sms', relation: 'owner', authorized: true, sender: OWNER_NUMBER, smsFromNumber: OWNER_NUMBER },
    stored: (w: string) => `[SOURCE: SMS FROM ${OWNER_NUMBER}]\n\n${w}\n\nTo: +12025550199\nMessage SID: SM-example` },
} as const;
type Channel = keyof typeof CHANNELS;

const ownerSays = (ch: Channel, id: string, words: string): void => insertMessage({
  id, agentId: AGENT, role: 'user', content: CHANNELS[ch].stored(words), channel: ch, senderId: CHANNELS[ch].sender, conversationId: 'conv-1',
  authorized: true, inboundMeta: JSON.stringify(CHANNELS[ch].meta),
} as Parameters<typeof insertMessage>[0]);

type Call = { systemPrompt: string; messages: Array<{ role: string; content: unknown }> };
/** One job turn of five reads; when `arrive`, the owner writes again while the second call is out. */
async function jobTurn(ch: Channel, arrive: boolean): Promise<Call[]> {
  freshWorld(ch);
  ownerSays(ch, 'ask-1', ASK);
  let i = 0;
  callModelSpy.mockImplementation(async () => {
    i++;
    if (i === 2 && arrive) ownerSays(ch, 'ask-2', LATER);
    const toolCalls = i <= 5 ? [{ id: `rd-${i}`, name: 'file_read', arguments: { path: `/riddles/page-${i}.txt` } }] : [];
    return { content: i <= 5 ? '' : 'The prize word is lantern.', toolCalls, inputTokens: 100, outputTokens: 5, stopReason: toolCalls.length ? 'tool_use' : 'end_turn' };
  });
  await runV2Turn(AGENT);
  return callModelSpy.mock.calls.map((c) => c[0] as Call);
}
/** The system prompt and the history ahead of the turn's first tool row. */
const prefix = (c: Call): string => {
  const at = c.messages.findIndex((m) => JSON.stringify(m.content).includes('page /riddles/page-1'));
  return JSON.stringify([c.systemPrompt, c.messages.slice(0, at)]);
};

describe('a message that arrives mid-turn waits for its own turn', () => {
  for (const ch of Object.keys(CHANNELS) as Channel[]) {
    it(`${ch}: the first message stays the one answered; the later one is quoted in its own words, never served; the prefix does not move`, async () => {
      const quiet = await jobTurn(ch, false);
      const busy = await jobTurn(ch, true);
      expect(busy.length).toBe(6);
      for (const c of busy.slice(2)) {
        const served = c.messages.filter((m) => JSON.stringify(m.content).includes(LABEL));
        expect(served.every((m) => JSON.stringify(m.content).includes(ASK)), 'only the first message may be served').toBe(true);
        const later = c.messages.filter((m) => JSON.stringify(m.content).includes(LATER));
        expect(later.every((m) => JSON.stringify(m.content).includes('Do NOT answer it in this turn')), 'the later one only as the quote').toBe(true);
        expect(later.some((m) => JSON.stringify(m.content).includes('[SOURCE:')), 'the quote is his words, not the header').toBe(false);
      }
      expect(busy.slice(2).some((c) => JSON.stringify(c.messages).includes(LATER)), 'the quote is given').toBe(true);
      expect(prefix(busy[2]), 'nothing moves ahead of the history').toBe(prefix(busy[1]));
      expect(busy[2].systemPrompt).toBe(quiet[2].systemPrompt);
    });
  }
});

const askOf = (id: string): string => (mockDb.current!.prepare("SELECT state FROM work WHERE kind = 'ask' AND root_id = ?").get(id) as { state: string }).state;
const markerOf = (c: Call): string => JSON.stringify(c.messages.find((m) => JSON.stringify(m.content).includes('end of recorded history'))?.content);

describe('its own turn answers it, whatever line reached the person meanwhile', () => {
  // The job runs past the start-line mark; the owner asks after its first step; its next answer rides a tool call.
  for (const startLine of ['On it.', 'Good progress, 2 of 5 riddles open so far.']) {
    it(`after the start line "${startLine}" it stays open, and its own turn is told to answer it now`, async () => {
      freshWorld('dashboard');
      ownerSays('dashboard', 'ask-1', ASK);
      const real = Date.now.bind(Date);
      const clock = vi.spyOn(Date, 'now');
      const script = [
        () => { clock.mockImplementation(() => real() + 31_000); return { toolCalls: [{ id: 'rd-1', name: 'file_read', arguments: { path: '/riddles/page-1.txt' } }] }; },
        () => { ownerSays('dashboard', 'ask-2', LATER); return { toolCalls: [{ id: 'rd-2', name: 'file_read', arguments: { path: '/riddles/page-2.txt' } }] }; },
        () => ({ content: startLine, toolCalls: [{ id: 'rd-3', name: 'file_read', arguments: { path: '/riddles/page-3.txt' } }] }),
        () => ({ content: 'The prize word is lantern, from the fifth riddle page.' }),
        () => ({ content: 'All done: the prize word, lantern, went to you just now.' }),
      ];
      callModelSpy.mockImplementation(async () => {
        const r = script.shift()?.() ?? {};
        return { content: '', toolCalls: [], inputTokens: 1, outputTokens: 1, ...r, stopReason: r.toolCalls ? 'tool_use' : 'end_turn' };
      });
      await runV2Turn(AGENT);
      const startRow = mockDb.current!.prepare(`SELECT d.outcome FROM messages m JOIN deliveries d ON d.message_id = m.id
        WHERE m.origin_intent = 'engine_start_ack' AND m.content = ?`).get(startLine);
      expect(startRow, 'the start line reached him').toEqual({ outcome: 'delivered' });
      expect([askOf('ask-1'), askOf('ask-2')]).toEqual(['done', 'open']);

      const before = callModelSpy.mock.calls.length;
      await runV2Turn(AGENT);
      const own = callModelSpy.mock.calls.slice(before).map((c) => c[0] as Call);
      expect(markerOf(own[0]), 'told it is not yet answered').toMatch(/NOT yet answered/);
      expect(markerOf(own[0]), 'told to answer it now, never told it may not speak of what went before').toMatch(/answer it now/i);
      expect(markerOf(own[0])).not.toMatch(/do not re-send/i);
      expect(askOf('ask-2')).toBe('done');
      clock.mockRestore();
    });
  }
});
