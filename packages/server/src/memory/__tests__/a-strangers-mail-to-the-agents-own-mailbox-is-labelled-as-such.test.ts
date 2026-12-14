// ════════════════════════════════════════════════════════════════════════════════════════
// A stranger's mail that landed in the AGENT'S OWN mailbox is addressed to the agent, not to
// the owner. The watcher stamps which mailbox caught the mail (`accountKind`), so the EVENTS
// bullet must say so instead of the owner-notice wording. The doors are the real ones: the
// notice is stored through the watcher's own inserts, the turn runs through `runV2Turn` with
// the real assembler, and what the model saw is read off `callModel`.
// ════════════════════════════════════════════════════════════════════════════════════════
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
const callModelSpy = vi.fn();
const executeToolSpy = vi.fn();
const googleReadMock = vi.fn();
const googleViews = { current: [] as Array<Record<string, unknown>> };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'own-mailbox-label', 'dojo.db'),
  };
});
vi.mock('../../agent/model.js', async () => {
  const actual = await vi.importActual<typeof import('../../agent/model.js')>('../../agent/model.js');
  return { ...actual, callModel: (...a: unknown[]) => callModelSpy(...a), getContextWindow: () => 200000 };
});
vi.mock('../../agent/tools/index.js', async () => {
  const actual = await vi.importActual<typeof import('../../agent/tools/index.js')>('../../agent/tools/index.js');
  const { classifyToolResult } = await vi.importActual<typeof import('../../agent/tool-outcome.js')>('../../agent/tool-outcome.js');
  return { ...actual, executeTool: async (...a: unknown[]) => classifyToolResult(await executeToolSpy(...a)), getFilteredTools: () => [] };
});
vi.mock('../../agent/runtime.js', () => ({
  injectAttachmentBlocks: vi.fn(), enforceModelCapabilities: () => ({ useTools: true }),
  getAgentRuntime: () => ({ handleMessage: async () => undefined }), clearConsumedOneShotFlags: vi.fn(),
}));
vi.mock('../../agent/pending-attachments.js', async () => {
  const actual = await vi.importActual<typeof import('../../agent/pending-attachments.js')>('../../agent/pending-attachments.js');
  return { ...actual, drainPendingAttachments: () => [], drainPendingAttachmentsWithCaptions: async () => [] };
});
vi.mock('../../costs/tracker.js', () => ({ recordCost: vi.fn() }));
vi.mock('../embeddings.js', () => ({
  queueEmbedding: vi.fn(), generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  storeEmbedding: async () => { /* not exercised */ }, refreshEmbedding: () => { /* not exercised */ },
}));
vi.mock('../vector-search.js', () => ({ vectorSearch: async () => [], hybridSearch: async () => [] }));
vi.mock('../../services/imessage-bridge.js', () => ({
  isAwaitingIMResponse: () => false, clearIMResponseFlag: vi.fn(),
  getPendingIMSenderRaw: () => null, stripSystemTags: (s: string) => s,
  parseSafeSenders: (raw: string | null) => (raw ? (JSON.parse(raw) as Array<{ address: string }>) : []),
  sendIMessageWithAttachment: vi.fn(), addressesMatch: (a: string, b: string) => a.toLowerCase() === b.toLowerCase(),
  getInboundSenderFor: () => null, sendAlert: vi.fn(),
  getTurnScopedImRecipient: () => null, getDefaultSender: () => null,
}));
vi.mock('../compaction.js', async () => {
  const actual = await vi.importActual<typeof import('../compaction.js')>('../compaction.js');
  return {
    ...actual,
    checkAndCompact: () => Promise.resolve({ leafCreated: 0, tokensReclaimed: 0 }),
    estimateAssembledTokens: () => ({ total: 1000, summaryTokens: 0, freshTailTokens: 1000, briefTokens: 0, freshTailCount: 1, summaryCount: 0 }),
  };
});
vi.mock('../../config/platform.js', () => ({
  clearPlatformConfigCache: vi.fn(),
  getOwnerName: () => 'TestUser', getPrimaryAgentId: () => 'primary', getPrimaryAgentName: () => 'Primary',
  getPMAgentId: () => 'pm', getPMAgentName: () => 'PM',
  getTrainerAgentId: () => 'trainer', getTrainerAgentName: () => 'Trainer',
  isSetupCompleted: () => true, setPlatformConfig: vi.fn(),
  isPrimaryAgent: (id: string) => id === 'primary', isPMAgent: (id: string) => id === 'pm',
  isTrainerAgent: (id: string) => id === 'trainer',
  getHealerAgentId: () => 'healer', getHealerAgentName: () => 'Healer', isHealerAgent: (id: string) => id === 'healer',
  getDreamerAgentId: () => 'dreamer', getDreamerAgentName: () => 'Dreamer', isDreamerAgent: (id: string) => id === 'dreamer',
  HOUSEHOLD_AGENT_IDS_KEY: 'household_agent_ids', getHouseholdAgentIds: () => [],
  isPermanentAgent: (id: string) => id === 'primary' || id === 'dreamer', isSystemServiceAgent: () => false,
  getSystemServiceAgentIds: () => [], getDashboardHiddenAgentIds: () => new Set<string>(), isDashboardHiddenAgent: () => false,
}));
vi.mock('../../agent/spawner.js', () => ({ checkTimeouts: vi.fn() }));
vi.mock('../../healer/injury-recovery.js', () => ({ onAgentInjured: vi.fn(), onAgentRecovered: vi.fn(), rehydrateInjuredAgents: vi.fn() }));
vi.mock('../../vault/maintenance.js', () => ({ isContextOverflowError: () => false, recoverDreamerFromContextOverflow: async () => false }));
vi.mock('../../services/capabilities.js', () => ({ removeCapability: vi.fn(), getModelCapabilities: () => ['tools'] }));
vi.mock('../../services/presence.js', () => ({
  getPresence: () => 'present', maybeForwardToImessage: vi.fn(), isImessageConfigured: () => false,
  isImessageEnabled: () => false, setPresence: vi.fn(),
}));
vi.mock('../../router/scorer.js', () => ({ scoreQuery: () => ({ tier: 'standard', scores: [], rawScore: 0, confidence: 0.5, latencyMs: 0 }) }));
vi.mock('../../router/selector.js', () => ({ selectModel: vi.fn(), logRouterDecision: vi.fn(), getSystemModel: () => null }));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  setLogLevel: vi.fn(), setLogBroadcast: vi.fn(), readLogEntries: () => [],
}));
vi.mock('../../google/client.js', () => ({ googleRead: (...a: unknown[]) => googleReadMock(...a) }));
vi.mock('../../google/auth.js', async () => {
  const actual = await vi.importActual<typeof import('../../google/auth.js')>('../../google/auth.js');
  return { ...actual, listGoogleAccountViews: () => googleViews.current };
});
vi.mock('../../services/image-gen-model.js', () => ({ getEffectiveImageGenModel: () => ({ modelId: 'm', providerId: 'p' }) }));
vi.mock('../../services/image-generation.js', () => ({
  generateImage: async () => ({ ok: false, code: 'HTTP', error: 'HTTP 500 from the image provider' }),
}));

import { runV2Turn } from '../../agent/v2/loop.js';
import { runMigrations } from '../../db/migrations.js';
import { submitUserMessage } from '../../gateway/routes/chat.js';
import { insertInboundMessageIfAbsent } from '../../work/ask-title.js';
import { recordInboundMeta } from '../../agent/v2/inbound-channel.js';
import { getRecentMessages } from '../store.js';
import { LabelFacts, rowSubject } from '../row-label.js';

const AGENT = 'primary';
let image: Buffer | null = null;
function freshDb(): Database.Database {
  if (!image) {
    const s = new Database(':memory:');
    mockDb.current = s;
    runMigrations();
    image = s.serialize();
    s.close();
  }
  const db = new Database(image);
  db.pragma('foreign_keys = ON');
  return db;
}

type Wire = { role: string; content: unknown };
/** Every model call this test made, as the array the provider would have received. */
const seen: Wire[][] = [];
/** The script: each entry answers one model call, in order. */
let script: Array<{ content?: string; fail?: string }> = [];
let toolSeq = 0;

function installModel(): void {
  callModelSpy.mockImplementation(async (params: { messages: Wire[] }) => {
    seen.push(JSON.parse(JSON.stringify(params.messages)) as Wire[]);
    const step = script.shift() ?? { content: '[no-reply]' };
    if (step.fail) throw new Error(step.fail);
    return { content: step.content ?? '', toolCalls: [], inputTokens: 1, outputTokens: 1, stopReason: 'end_turn' };
  });
  executeToolSpy.mockImplementation(async (...a: unknown[]) => {
    const tc = a.find((x) => x && typeof x === 'object' && 'id' in (x as object)) as { id: string; name: string };
    return { toolCallId: tc.id, name: tc.name, content: `results for ${JSON.stringify((tc as unknown as { arguments?: unknown }).arguments ?? {})}`, isError: false };
  });
}

/** The text of one wire message, every block flattened (tool blocks as JSON). */
function textOf(m: Wire): string {
  if (typeof m.content === 'string') return m.content;
  return (m.content as Array<Record<string, unknown>>).map((b) =>
    b.type === 'text' ? String(b.text) : JSON.stringify(b)).join('\n');
}

async function turn(...steps: typeof script): Promise<Wire[][]> {
  const before = seen.length;
  script = steps;
  await runV2Turn(AGENT);
  return seen.slice(before);
}

beforeEach(() => {
  const db = freshDb();
  mockDb.current = db;
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
              VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')`).run();
  seen.length = 0;
  script = [];
  toolSeq = 0;
  callModelSpy.mockReset();
  executeToolSpy.mockReset();
  googleReadMock.mockReset();
  installModel();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

/** A stranger's mail into the AGENT'S own mailbox, written by the watcher's own two insert calls. */
function noticeNow(id: string, subject: string): void {
  const conv = mockDb.current!.prepare(`INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, thread_root, created_at)
                                         VALUES (?, ?, 'email', 'gmail', 'billing@vendor.example', ?, datetime('now'))`);
  conv.run(`conv-${id}`, AGENT, `th-${id}`);
  insertInboundMessageIfAbsent({
    id, agentId: AGENT, role: 'user', conversationId: `conv-${id}`, channel: 'email', senderId: 'billing@vendor.example', authorized: false,
    content: `[SOURCE: GMAIL NOTIFICATION: agent.box@example.com (agent's Google account)]\n\nFrom: Billing Desk <billing@vendor.example>\nSubject: ${subject}\nPreview: ${subject} is attached.`,
  });
  recordInboundMeta(id, { channel: 'email', accountKind: 'agent', authorized: false, sender: 'billing@vendor.example', emailMessageId: `gm-${id}`, emailService: 'gmail', emailAccount: 'agent.box@example.com', emailSubject: subject } as never);
}

/** The EVENTS block of one model call, '' when the call saw none. */
function eventsBlock(call: Wire[]): string {
  return call.map(textOf).find((x) => x.includes('EVENTS & NOTICES')) ?? '';
}

describe('a stranger\'s mail to the agent\'s own mailbox is labelled as such', () => {
  it('the EVENTS bullet says the mail came to the agent\'s own mailbox, not as a notice to the owner', async () => {
    noticeNow('invoice-1', 'QUARTZ invoice');
    await submitUserMessage(AGENT, 'Anything new?');
    const t1 = await turn({ content: 'One notice.' });
    const events = eventsBlock(t1[0]);
    expect(events, 'the mail notice must show in EVENTS').toContain('QUARTZ invoice');
    // The bullet's first line carries its label: the mail's subject sits inside the fenced gist below it.
    const firstLine = events.slice(events.lastIndexOf('•', events.indexOf('QUARTZ invoice')));
    const bullet = firstLine.slice(0, firstLine.indexOf('\n'));
    expect(bullet).toContain('[mail TO YOUR OWN MAILBOX, from billing@vendor.example]');
    expect(bullet).not.toContain('TO THE OWNER');
    // The head explains that third label, so the agent need not guess what such a mail is.
    expect(events).toContain('A mail TO YOUR OWN MAILBOX was sent to your own address');
  });

  it('the same mail reads as a mail to the agent\'s own mailbox on the conversation view too', () => {
    noticeNow('invoice-2', 'QUARTZ invoice');
    const row = getRecentMessages(AGENT, 10).find((m) => m.id === 'invoice-2');
    expect(row, 'the notice is in the agent\'s view').toBeTruthy();
    const subject = rowSubject(row!, new LabelFacts(AGENT));
    expect(subject).toContain('mail to your own mailbox from billing@vendor.example');
    expect(subject).not.toContain('not addressed to you');
  });
});
