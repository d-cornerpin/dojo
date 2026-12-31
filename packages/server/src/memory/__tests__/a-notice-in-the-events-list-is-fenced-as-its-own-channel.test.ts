// ════════════════════════════════════════════════════════════════════════════════════════
// A notice's EVENTS gist is fenced as the outside text of its own channel: a voicemail as a
// transcript, a text as a text message, a mail as an email. The doors are the real ones: the
// notice is stored through the inbound inserts, the turn runs through `runV2Turn` with the real
// assembler, and what the model saw is read off `callModel`.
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
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'notice-gist-own-channel', 'dojo.db'),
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
  getAgentRuntime: () => ({ handleMessage: async () => undefined }),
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
vi.mock('../vector-search.js', () => ({ vectorSearch: async () => [] }));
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
  getHouseholdAgentIds: () => [],
  isSystemServiceAgent: () => false,
  getSystemServiceAgentIds: () => [], getDashboardHiddenAgentIds: () => new Set<string>(), isDashboardHiddenAgent: () => false,
}));
vi.mock('../../agent/spawner.js', () => ({ checkTimeouts: vi.fn() }));
vi.mock('../../healer/injury-recovery.js', () => ({ onAgentInjured: vi.fn(), onAgentRecovered: vi.fn(), rehydrateInjuredAgents: vi.fn() }));
vi.mock('../../vault/maintenance.js', () => ({ isContextOverflowError: () => false, recoverDreamerFromContextOverflow: async () => false }));
vi.mock('../../services/capabilities.js', () => ({ removeCapability: vi.fn(), getModelCapabilities: () => ['tools'], lacksCapability: (_m: string, c: string) => c !== 'tools' }));
vi.mock('../../services/presence.js', () => ({
  getPresence: () => 'present', isImessageConfigured: () => false, setPresence: vi.fn(),
}));
vi.mock('../../router/scorer.js', () => ({ scoreQuery: () => ({ tier: 'standard', scores: [], rawScore: 0, confidence: 0.5, latencyMs: 0 }) }));
vi.mock('../../router/selector.js', () => ({ selectModel: vi.fn(), logRouterDecision: vi.fn(), getSystemModel: () => null }));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  setLogBroadcast: vi.fn(), readLogEntries: () => [],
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
import { buildLeafSummaryInput } from '../compaction.js';
import { getSummariesByAgent } from '../dag.js';
import { insertMessage } from '../message-store.js';
import { getMessagesByIds } from '../store.js';
import { fenceRanges } from '../../tools/external-content.js';
import { strangerTextNotice } from '../../tools/inbound-fences.js';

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

/** A notice from someone the agent may not answer, stored as the inbound doors store it. */
function notice(id: string, channel: 'phone' | 'sms' | 'email', sender: string, content: string, extra: Record<string, unknown> = {}): void {
  mockDb.current!.prepare(`INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, thread_root, created_at)
                           VALUES (?, ?, ?, 'p', ?, ?, datetime('now'))`).run(`conv-${id}`, AGENT, channel, sender, `th-${id}`);
  insertInboundMessageIfAbsent({ id, agentId: AGENT, role: 'user', conversationId: `conv-${id}`, channel, senderId: sender, authorized: false, content });
  recordInboundMeta(id, { channel, accountKind: 'agent', authorized: false, sender, ...extra } as never);
}

/** The fence head of the EVENTS line that holds `marker`. */
async function fenceHeadOf(marker: string): Promise<string> {
  await submitUserMessage(AGENT, 'Anything new?');
  const [call] = await turn({ content: 'One notice.' });
  const events = call.map(textOf).find((x) => x.includes('EVENTS & NOTICES')) ?? '';
  const f = fenceRanges(events).find((r) => events.slice(r.bodyStart, r.bodyEnd).includes(marker));
  expect(f, `the gist holding ${marker} must sit inside a real EXTERNAL fence`).toBeDefined();
  return events.slice(f!.headStart, f!.bodyStart);
}

describe('a notice in the EVENTS list is fenced as its own channel', () => {
  it('a voicemail is fenced as a transcript, never as a mail', async () => {
    notice('vm-1', 'phone', '+12025550100', 'Voicemail from +12025550100: Preview: VOICEQUARTZ please call back');
    const head = await fenceHeadOf('+12025550100');
    expect(head).toContain('[EXTERNAL transcript ');
    expect(head).not.toContain('EXTERNAL email');
    expect(head).not.toMatch(/mail/i);
  });

  it('a text from an unknown number is fenced as a text message', async () => {
    notice('sms-1', 'sms', '+12025550111', 'Preview: SMSQUARTZ are you there');
    const head = await fenceHeadOf('+12025550111');
    expect(head).toContain('[EXTERNAL text message ');
    expect(head).not.toMatch(/mail/i);
  });

  it('a mail notice is still fenced as an email', async () => {
    notice('mail-1', 'email', 'billing@vendor.example', 'From: Billing Desk <billing@vendor.example>\nSubject: QUARTZ invoice\nPreview: QUARTZ invoice is attached.',
      { accountKind: 'user', emailSubject: 'QUARTZ invoice' });
    expect(await fenceHeadOf('QUARTZ invoice')).toContain('[EXTERNAL email ');
  });

  it('a notice that wakes a turn is read whole there, and its own note keeps those words', async () => {
    const body = `${'The invoice is attached. '.repeat(12)}WHOLEQUARTZ`;
    notice('mail-2', 'email', 'billing@vendor.example', `Subject: Invoice\nPreview: ${body}`, { accountKind: 'user', emailSubject: 'Invoice' });
    const [call] = await turn({ content: '[no-reply]' });
    expect(call.map(textOf).join('\n')).toContain('WHOLEQUARTZ');
    expect(buildLeafSummaryInput(getMessagesByIds(['mail-2']))).toContain('WHOLEQUARTZ');
  });

  it("a stranger's texts that woke turns: a small conversation keeps his sentence, a larger one reaches the writer with his words", async () => {
    const text = (id: string, sender: string, words: string): void =>
      notice(id, 'sms', sender, strangerTextNotice(`[SOURCE: SMS FROM ${sender}]`, 'the owner', sender, words));
    text('small', '+12025550111', `${'I saw the van at the gate. '.repeat(8)}Is it still for SALEQUARTZ?`);
    await turn({ content: 'Yes, it is.' });
    for (const n of ['FIRST', 'SECOND']) {
      text(n, '+12025550122', `${'The door has a dent. '.repeat(45)}${n}QUARTZ`);
      mockDb.current!.prepare("UPDATE messages SET conversation_id = 'conv-FIRST' WHERE id = ?").run(n);
      await turn({ content: 'Thank you.' });
    }
    const last = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: 'Good morning.' }).id;
    const throughSeq = mockDb.current!.prepare('SELECT seq - 1 FROM messages WHERE id = ?').pluck().get(last) as number;
    seen.length = 0;
    callModelSpy.mockImplementation(async (p: { messages: Wire[] }) => {
      seen.push(p.messages);
      return { content: 'Short summary.', toolCalls: [], usage: {}, stopReason: 'stop' };
    });
    const { checkAndCompact } = await vi.importActual<typeof import('../compaction.js')>('../compaction.js');   // the real pass
    await checkAndCompact(AGENT, 'm', 200_000, { leaving: { cause: 'full', throughSeq, rowsLeaving: 1 }, inTheBackground: true });
    const notes = getSummariesByAgent(AGENT);
    const small = notes.find((n) => n.subjectKey === 'conv:conv-small')!.content;
    const [fence] = fenceRanges(small);
    expect(small.slice(fence.bodyStart, fence.bodyEnd)).toContain('Is it still for SALEQUARTZ?');
    const asked = seen.map((call) => call.map(textOf).join('\n'));
    expect(asked.filter((t) => t.includes('SALEQUARTZ'))).toEqual([]);
    expect(asked.some((t) => t.includes('FIRSTQUARTZ') && t.includes('SECONDQUARTZ'))).toBe(true);
    expect(notes.find((n) => n.subjectKey === 'conv:conv-FIRST')!.content).toContain('Short summary.');
  });
});
