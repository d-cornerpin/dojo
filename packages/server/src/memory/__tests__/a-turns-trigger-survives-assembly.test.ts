// A turn's trigger row (an engine event or an unauthorized inbound notice) survives assembly.
// engineEventKeepFullId keeps it as live tail content, so a history-sparse turn still assembles.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));

vi.mock('../embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
}));

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* not exercised */ } }));

vi.mock('../../tools/tool-docs.js', () => ({
  measureAgentToolPayloadTokens: async () => 1000,
}));

vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'x', toolCalls: [], usage: {} }),
  getContextWindow: () => CONTEXT_WINDOW,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));

vi.mock('../vector-search.js', () => ({
  vectorSearchMany: async () => [{}],
  vectorSearch: async () => [],
}));

import { assembleContext } from '../assembler.js';
import { runMigrations } from '../../db/migrations.js';

const AGENT = 'agent-t83-behavworker';
const AGENT_NOTIF = 'agent-t83-notification';
const MODEL = 'model-t83';
const CONTEXT_WINDOW = 200000;
const T0 = Date.parse('2026-09-20T23:21:30Z');

// Distinct tokens embedded in seeded rows, so arrival checks are substring tests on output.
const TRIGGER_FP = 'COMPLETION-REPORT-TRIGGER-FINGERPRINT-6f11';
const AMBIENT_FP = 'STALE-SCHEDULER-NOTICE-FINGERPRINT-3a09';
const A2A_REQUEST_FP = 'A2A-REQUEST-APPROVAL-TOKEN-FINGERPRINT-88cd';
const NOTIFICATION_FP = 'MAILBOX-NOTICE-TRIGGER-FINGERPRINT-d271';
const OLDER_NOTIFICATION_FP = 'EARLIER-UNAUTHORIZED-NOTICE-FINGERPRINT-91ae';

let tseq = 0;

function insertRow(p: {
  id: string; role: string; content: string; lane: 'owner' | 'a2a' | 'events';
  originIntent?: string | null; inboundMeta?: string | null; agentId?: string;
}): void {
  tseq += 1;
  mockDb.current!.prepare(
    `INSERT INTO messages (id, agent_id, role, lane, content, display_kind, display_tier,
                           turn_number, provenance, authorized, token_count, created_at, origin_intent,
                           inbound_meta)
     VALUES (?, ?, ?, ?, ?, ?, ?, 2, 'live', 1, ?, ?, ?, ?)`,
  ).run(
    p.id, p.agentId ?? AGENT, p.role, p.lane, p.content,
    p.lane === 'events' ? 'engine-note' : p.lane === 'a2a' ? 'a2a' : (p.role === 'assistant' ? 'agent-text' : 'user-text'),
    p.lane === 'owner' ? 'user-visible' : 'agent-only',
    Math.max(1, Math.ceil(p.content.length / 4)), T0 + tseq * 1000, p.originIntent ?? null,
    p.inboundMeta ?? null,
  );
}

// Seed a fresh spawn: a prior tool call and its result, plus a pending engine-event trigger.
function seedTheFreshSpawnShape(triggerOriginIntent: string, triggerFp: string): string {
  const db = mockDb.current!;
  db.prepare(
    "INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://localhost:8000/v1')",
  ).run();
  db.prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
     VALUES (?, 'p', 'ds4-local', 'DS4', ?, 4096, '["tools","thinking"]', 1)`,
  ).run(MODEL, CONTEXT_WINDOW);
  db.prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', ?, '{}')")
    .run(AGENT, 'T83Worker', MODEL);

  // A real tool_use/tool_result pair, so the tail renders the way a fresh spawn's does.
  insertRow({
    id: 't83-assistant-tool-use', role: 'assistant', lane: 'a2a',
    content: JSON.stringify([
      { type: 'tool_use', id: 'call_send', name: 'send_to_agent',
        input: { agent: 'HarnessBot', intent: 'DELIVERABLE', thread_id: 'thread-abc', payload: 'the answer' } },
    ]),
  });
  insertRow({
    id: 't83-tool-result', role: 'tool', lane: 'a2a',
    content: JSON.stringify([
      { type: 'tool_result', tool_use_id: 'call_send', is_error: false,
        content: '[A2A:DELIVERABLE] Message delivered to "HarnessBot" on thread thread-abc.' },
    ]),
  });

  const triggerId = 't83-trigger';
  insertRow({
    id: triggerId, role: 'user', lane: 'events', originIntent: triggerOriginIntent,
    content:
      `[Engine event: ${triggerOriginIntent}] You just finished work the owner asked for while you were ` +
      `talking to another agent, so they have not seen the result yet: [${triggerFp}]. Send the owner ONE ` +
      `short completion note. If there is genuinely nothing worth telling them, reply with [no-reply].`,
  });
  return triggerId;
}

// Seed a notification turn: a prior self-output row plus an unauthorized mailbox notice,
// optionally an older one, to show the exemption covers this row alone.
function seedTheNotificationShape(opts: { withOlderUnauthorizedNotice?: boolean } = {}): string {
  const db = mockDb.current!;
  db.prepare(
    "INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p2','P2','openai-compatible','api_key','http://localhost:8001/v1')",
  ).run();
  db.prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
     VALUES (?, 'p2', 'ds4-local-2', 'DS4', ?, 4096, '["tools","thinking"]', 1)`,
  ).run(MODEL, CONTEXT_WINDOW);
  db.prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', ?, '{}')")
    .run(AGENT_NOTIF, 'T83Notified', MODEL);

  // A prior assistant line: the only other content the tail holds once this trigger is swept.
  insertRow({
    id: 't83-notif-prior-reply', role: 'assistant', lane: 'owner', agentId: AGENT_NOTIF,
    content: 'Sure — noted, nothing else pending right now.',
  });

  if (opts.withOlderUnauthorizedNotice) {
    insertRow({
      id: 't83-notif-older', role: 'user', lane: 'owner', agentId: AGENT_NOTIF,
      inboundMeta: JSON.stringify({ channel: 'email', sender: 'newsletter@example.com', authorized: false }),
      content: `[SOURCE: GMAIL NOTIFICATION] [MAILBOX EVENT] an earlier, already-seen notice. [${OLDER_NOTIFICATION_FP}]`,
    });
  }

  const triggerId = 't83-notif-trigger';
  insertRow({
    id: triggerId, role: 'user', lane: 'owner', agentId: AGENT_NOTIF,
    inboundMeta: JSON.stringify({ channel: 'email', sender: 'unknown@example.com', authorized: false }),
    content:
      `[SOURCE: GMAIL NOTIFICATION] [MAILBOX EVENT] the owner's inbox just received an email. ` +
      `This email was NOT sent to you and is NOT a request for you to do anything. [${NOTIFICATION_FP}]`,
  });
  return triggerId;
}

const textOf = (msgs: Array<{ content: unknown }>): string =>
  msgs.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');

beforeEach(() => {
  tseq = 0;
  mockDb.current = new Database(':memory:');
  runMigrations();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('T83 §1 — REPRODUCTION: the incident shape, driven at the real assembler', () => {
  it('RED-BY-CONSTRUCTION: without the keep-full id (the pre-fix gate\'s outcome for a non-a2a_request intent), the LIVE tail collapses to zero and the assembler falls back', async () => {
    seedTheFreshSpawnShape('completion_report', TRIGGER_FP);

    // assembleContext recovers from an empty array itself, so collapse shows in the fallback lane.
    const ctx = await assembleContext(AGENT, MODEL, { isEngineTurn: true, engineEventKeepFullId: null });

    expect(ctx.messageEntryIds).toContain('lane.empty-context-fallback');
  });

  it('GREEN: with the keep-full id the FIXED gate now computes for ANY pending engine event, the trigger survives as LIVE tail content — no fallback needed', async () => {
    const triggerId = seedTheFreshSpawnShape('completion_report', TRIGGER_FP);

    const ctx = await assembleContext(AGENT, MODEL, { isEngineTurn: true, engineEventKeepFullId: triggerId });

    expect(ctx.messageEntryIds).not.toContain('lane.empty-context-fallback');
    expect(ctx.messages.length).toBeGreaterThan(0);
    expect(textOf(ctx.messages)).toContain(TRIGGER_FP);
  });

  it('GREEN, regression control: the ORIGINAL exemption (an a2a_request intent) still keeps full — the broadened rule is a strict superset, not a replacement', async () => {
    const triggerId = seedTheFreshSpawnShape('a2a_request', A2A_REQUEST_FP);

    const ctx = await assembleContext(AGENT, MODEL, { isEngineTurn: true, engineEventKeepFullId: triggerId });

    expect(ctx.messages.length).toBeGreaterThan(0);
    expect(textOf(ctx.messages)).toContain(A2A_REQUEST_FP);
  });
});

describe('T83 §2 — CONTROL: the fix does not widen what the awareness lane gists', () => {
  it('an AMBIENT engine notice that is NOT this turn\'s own pending event still gets swept out of the live tail', async () => {
    const triggerId = seedTheFreshSpawnShape('completion_report', TRIGGER_FP);
    // A later, still-unserved engine notice: ambient awareness, not this turn's trigger.
    insertRow({
      id: 't83-ambient-notice', role: 'user', lane: 'events', originIntent: 'scheduler',
      content: `[Scheduler] the 6pm garbage reminder fired and was delivered. [${AMBIENT_FP}]`,
    });

    const ctx = await assembleContext(AGENT, MODEL, { isEngineTurn: true, engineEventKeepFullId: triggerId });

    expect(textOf(ctx.messages)).toContain(TRIGGER_FP);
    expect(textOf(ctx.messages)).not.toContain(AMBIENT_FP);
    expect(ctx.eventsLane ?? '').toContain('garbage reminder');
  });
});

// The notification turn is the same class: exempting its trigger row keeps the tail alive.

const OWNER_ON_DASHBOARD = {
  kind: 'user' as const, name: 'the owner', relation: 'owner' as const, channel: 'dashboard' as const,
  senderId: null, threadId: null, senderIsAgent: false,
};

describe('T83 §3 — the notification turn is the same class, closed the same way', () => {
  it('RED-BY-CONSTRUCTION: without the keep-full id, the notification trigger is gisted away and the leading-role strip empties the tail', async () => {
    seedTheNotificationShape();

    // A notification turn with no keep-full id: what happens when its trigger is not exempted.
    const ctx = await assembleContext(AGENT_NOTIF, MODEL, {
      isNotificationTurn: true, counterparty: OWNER_ON_DASHBOARD, engineEventKeepFullId: null,
    });

    expect(ctx.messageEntryIds).toContain('lane.empty-context-fallback');
  });

  it('GREEN: with the keep-full id the FIXED gate now computes for the notification trigger, it survives as LIVE tail content', async () => {
    const triggerId = seedTheNotificationShape();

    const ctx = await assembleContext(AGENT_NOTIF, MODEL, {
      isNotificationTurn: true, counterparty: OWNER_ON_DASHBOARD, engineEventKeepFullId: triggerId,
    });

    expect(ctx.messageEntryIds).not.toContain('lane.empty-context-fallback');
    expect(ctx.messages.length).toBeGreaterThan(0);
    expect(textOf(ctx.messages)).toContain(NOTIFICATION_FP);
  });

  it('CONTROL: an OLDER unauthorized notice that is NOT this turn\'s own trigger still gets swept into the gist — the exemption is this row alone', async () => {
    const triggerId = seedTheNotificationShape({ withOlderUnauthorizedNotice: true });

    const ctx = await assembleContext(AGENT_NOTIF, MODEL, {
      isNotificationTurn: true, counterparty: OWNER_ON_DASHBOARD, engineEventKeepFullId: triggerId,
    });

    expect(textOf(ctx.messages)).toContain(NOTIFICATION_FP);
    // An older unauthorized notice is gisted, not exempted: the keep is per row, not per class.
    expect(textOf(ctx.messages)).not.toContain(OLDER_NOTIFICATION_FP);
    expect(ctx.eventsLane ?? '').toContain('newsletter@example.com');
  });
});
