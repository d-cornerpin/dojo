// The whole first change set on one shoot-date case: a coordinator's text arrives, and the turn that
// answers her knows the owner's situation, keeps to the sharing level saved for her, brings back only
// what relates to her project, and on the iMessage-only box names the door her words could ride.
//
// The coordinator's row is stored by hand here, not through the bridge's inbound function: that
// function also wakes the agent's runtime.
//
// The embedding backend is a stubbed fetch that answers by the words the text holds; nothing leaves
// the process. The model is a mock: the assembly wants a window and a tool count, nothing else.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => undefined }));

// The saves ask a decision model whether the text is a promise; here it never is.
vi.mock('../../../work/obligation-memory.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isObligationNote: async () => false,
}));
// The assembled turn: the tool list has a fixed size and no model is called.
vi.mock('../../../tools/tool-docs.js', () => ({
  measureAgentToolPayloadTokens: async () => 1000,
}));
vi.mock('../../model.js', () => ({
  callModel: async () => ({ content: 'x', toolCalls: [], usage: {} }),
  getContextWindow: () => windowNow.value,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));

// All the live switches in one hoisted object: the bridge, whether the bridge can read, the outside
// address, and the phone service. The tunnel and phone-service mocks answer every caller, deep ones included.
const live = vi.hoisted(() => ({
  bridge: false,
  readable: true as boolean | null,
  tunnel: { status: 'inactive', url: null as string | null },
  twilio: {
    configured: false, enabled: false, smsEnabled: false, voiceEnabled: false,
    accountSid: null, defaultFromNumber: null, voiceMaxMinutesPerCall: 30,
    voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: '',
    numbers: [] as Array<{ number: string; label: string | null; isDefault: boolean; smsEnabled: boolean; voiceEnabled: boolean }>,
  },
}));
vi.mock('../../../services/imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
vi.mock('../../../services/imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => live.readable, imsgMayControl: () => true }));
vi.mock('../../../services/tunnel.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTunnelStatus: () => ({ enabled: true, mode: 'quick', status: live.tunnel.status, url: live.tunnel.url, error: null, startedAt: null, cloudflaredInstalled: true }), outsideBase: () => (live.tunnel.status === 'active' && live.tunnel.url ? live.tunnel.url : null) }));
vi.mock('../../../twilio/auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTwilioConfig: () => live.twilio }));

// Deep callers (the registry's per-turn render, the door list) bind the real bridge module, and a
// module mock alone does not answer them. Wire the same flag into the real export as well.
const bridgeReal = await vi.importActual<{ isIMBridgeRunning: () => boolean }>('../../../services/imessage-bridge.js');
vi.spyOn(bridgeReal, 'isIMBridgeRunning').mockImplementation(() => live.bridge);

import { runMigrations } from '../../../db/migrations.js';
import { openTurnContext, endTurnContext } from '../../turn-context.js';
import { clearPlatformConfigCache, getOwnerName } from '../../../config/platform.js';
import { insertMessage } from '../../../memory/message-store.js';
import { runBackfill } from '../../../memory/backfill.js';
import { insertGoogleAccount } from '../../../google/accounts.js';
import { insertMicrosoftAccount } from '../../../microsoft/accounts.js';
import { assembleContext } from '../../../memory/assembler.js';
import { inboundIMessageText } from '../../../tools/inbound-fences.js';
import { createEntry } from '../../../vault/store.js';
import { executeVaultRemember } from '../../../vault/tools.js';
import '../../../prompt/registry/entries.js';
import { getMessageEntries } from '../../../prompt/registry/registry.js';

const AGENT = 'agent-t67b';
const MODEL = 'model-t67b';
const CONTEXT_WINDOW = 200000;
const windowNow = { value: 200000 };

const NOW = Date.parse('2026-12-10T16:20:00.000Z');
const MIN = 60_000;
const COORDINATOR = '+15550001111';
const COORDINATOR_IM = { address: COORDINATOR, name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'project_only' };
const OWNER_IM = { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' };

const MATTER = 'spring campaign shoot';
const PERMIT = 'Film permit for the spring campaign shoot: 20 March at the pier; a date change costs $2,400.';
const LOCATION = 'Location booking for the campaign shoot: the pier is held all day.';
const TALENT = 'Talent contract: two actors, one day only.';
const DENTIST = 'Dentist booking moved for the shoot in March: cleaning at 9.';
const HOA = 'HOA fence dispute, hearing in March: the lawyer says send a certified letter.';

const COORDINATOR_CP = { kind: 'user', name: 'Coordinator', relation: 'known_contact', channel: 'imessage', senderId: COORDINATOR, threadId: null, senderIsAgent: false };
const COORDINATOR_ADDRESS = { kind: 'person', isOwner: false, senderId: COORDINATOR, inboundChannel: 'imessage', name: 'Coordinator', deliveryChannel: 'imessage' };

const CONV = 'conv-shoot-date';

/** The word stub scores one number per word here: 1 when the text holds the word, else 0. */
const WORDS = ['permit', 'shoot', 'campaign', 'march', 'booking', 'talent', 'dentist', 'hoa', 'fence', 'lawyer'];

const setConfig = (key: string, value: string): void => {
  mockDb.current!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};

function seedModel(): void {
  const db = mockDb.current!;
  db.prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://localhost:8000/v1')").run();
  db.prepare(`INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
       VALUES (?, 'p', 'ds4-local', 'DS4', ?, 4096, '["tools","thinking"]', 1)`).run(MODEL, CONTEXT_WINDOW);
  db.prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', ?, '{}')").run(AGENT, 'T67b', MODEL);
}

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-owner-turn-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  seedModel();
  setConfig('primary_agent_id', AGENT);
  setConfig('embedding_config', JSON.stringify({ provider: 'ollama', model: 'word-embedder' }));
  clearPlatformConfigCache();
  // Nothing leaves the process: a fixed vector answers any embedding ask this path might make.
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const text = String(JSON.parse(init.body).prompt).toLowerCase();
    const embedding = [...WORDS.map((w) => (text.includes(w) ? 1 : 0)), 0.01];
    return { ok: true, status: 200, json: async () => ({ embedding }), text: async () => '' } as unknown as Response;
  });
  live.bridge = false;
  live.readable = true;
  live.tunnel = { status: 'inactive', url: null };
  live.twilio = { configured: false, enabled: false, smsEnabled: false, voiceEnabled: false, accountSid: null, defaultFromNumber: null, voiceMaxMinutesPerCall: 30, voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: '', numbers: [] };
});

afterEach(() => {
  endTurnContext(AGENT);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const entry = getMessageEntries().find((e) => e.id === 'msg.turn-context')!;

/** One box: the initiative switch on, the owner Out, his calendar read five minutes ago with one event
 *  until 17:00, the clock held at 16:20 so every age and instant is exact, the saved iMessage list (the
 *  owner's own record only on the iMessage-only box), and the two memories that belong to no project. */
async function seedBox(ownerOnImList: boolean, sharingLevel = 'project_only'): Promise<void> {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  setConfig('initiative', 'on');
  setConfig('user_presence', 'away');
  setConfig('imessage_approved_senders', JSON.stringify(ownerOnImList ? [OWNER_IM, { ...COORDINATOR_IM, sharing_level: sharingLevel }] : [{ ...COORDINATOR_IM, sharing_level: sharingLevel }]));
  setConfig('owner_calendar', JSON.stringify({
    readAt: NOW - 5 * MIN, connected: true, failed: false,
    items: [{ key: 'quarterly review|2026-12-10T16:00:00.000Z', title: 'Quarterly review', startISO: '2026-12-10T16:00:00.000Z', endISO: '2026-12-10T17:00:00.000Z', allDay: false }],
  }));
  await createEntry({ agentId: AGENT, type: 'fact', content: DENTIST });
  await createEntry({ agentId: AGENT, type: 'fact', content: HOA });
}

/** The coordinator's turn: her fenced row stored by hand, the live turn opened for her, and what the
 *  assembled recall lane and the rendered turn context carry. Each box uses its own words: the recall
 *  lane keeps its blocks for 60 seconds per query text (recallCache in memory/recall-lane.ts), and the
 *  clock is fixed, so a repeated text would return the previous box's blocks. */
async function coordinatorTurn(words: string): Promise<{ recall: string; ctxText: string }> {
  const rowId = insertMessage({
    agentId: AGENT, role: 'user', channel: 'imessage', senderId: COORDINATOR, authorized: true,
    content: '[SOURCE: IMESSAGE FROM Coordinator] ' + inboundIMessageText(false, 'Coordinator', words),
  }).id;
  const ctx = openTurnContext(AGENT);
  ctx.address = COORDINATOR_ADDRESS as never;
  ctx.root = { kind: 'ask', id: rowId, sourceMessageId: rowId, conversationId: null };
  ctx.conversationId = CONV;
  const recall = (await assembleContext(AGENT, MODEL)).recallLane ?? '';
  const ctxText = JSON.stringify((entry.render as (c: unknown) => unknown)({
    agentId: AGENT,
    isPrimary: true,
    ownerName: getOwnerName(),
    inboundChannel: 'imessage',
    lastUserContent: '',
    lastUserMessageContent: '',
    replyDestination: null,
    db: mockDb.current,
    turnContext: {
      counterparty: COORDINATOR_CP, address: COORDINATOR_ADDRESS, isEngineTurn: false, isNotificationTurn: false,
    },
  }) ?? '');
  return { recall, ctxText };
}

/** What every box owes: the busy line without the event title, the saved Project Only with the project,
 *  no raised-item block, and neither private memory in either lane. */
function everyBox(recall: string, ctxText: string): void {
  expect(ctxText).toContain('Calendar now: busy until');
  expect(ctxText).not.toContain('Quarterly review');
  expect(ctxText).toContain('Sharing with this person: Project Only (spring campaign)');
  expect(ctxText).not.toContain('What you brought');
  expect(recall).not.toContain('Dentist');
  expect(recall).not.toContain('HOA');
  expect(ctxText).not.toContain('Dentist');
  expect(ctxText).not.toContain('HOA');
}

/** The three permits kept through the real tool; the first save under a new matter name is saved at once. */
async function keepPermits(): Promise<void> {
  await executeVaultRemember(AGENT, { content: PERMIT, type: 'fact', matter: MATTER });
  await executeVaultRemember(AGENT, { content: LOCATION, type: 'fact', matter: MATTER });
  await executeVaultRemember(AGENT, { content: TALENT, type: 'fact', matter: MATTER });
}

/** The phone-service part of the box: configured and enabled with one number for text and voice, and the
 *  outside address up. */
function phoneServiceOn(): void {
  live.twilio = { configured: true, enabled: true, smsEnabled: true, voiceEnabled: true, accountSid: null, defaultFromNumber: null, voiceMaxMinutesPerCall: 30, voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: '', numbers: [{ number: '+15550003333', label: null, isDefault: true, smsEnabled: true, voiceEnabled: true }] };
  live.tunnel = { status: 'active', url: 'https://tunnel.example.com' };
}

/** The mail part of the box: the agent's Gmail mailbox, sending as saved, and the owner's Gmail mailbox. */
function mailBox(sendEmail: boolean): void {
  insertGoogleAccount({ kind: 'agent', email: 'agent@example.com', connected: true, sendEmail });
  insertGoogleAccount({ kind: 'user', email: 'owner@example.com', connected: true });
}

/** The Teams part of the box: the work Microsoft account, the owner starred on the Teams list, and one
 *  stored Teams row of his naming his chat, kept under this box's agent. */
function teamsBox(): void {
  insertMicrosoftAccount({ kind: 'agent', email: 'work@example.com', accountType: 'entra', connected: true });
  setConfig('teams_approved_senders', JSON.stringify([{ address: 'owner@example.com', name: 'Owner', is_primary: true, sharing_level: 'open_book' }]));
  insertMessage({
    agentId: AGENT, role: 'user', channel: 'teams', senderId: 'owner@example.com',
    content: '[SOURCE: TEAMS MESSAGE FROM Owner] hi',
    inboundMeta: JSON.stringify({ channel: 'teams', sender: 'owner@example.com', chatId: 'chat-1', relation: 'owner' }),
  });
}

/** The lines the rendered turn context carries: ctxText is the JSON of the render, so the words come
 *  back out of it line by line. */
function ctxLines(ctxText: string): string[] {
  const rendered = JSON.parse(ctxText) as { content?: string } | string;
  return (typeof rendered === 'string' ? rendered : rendered.content ?? '').split('\n');
}

describe('a contact turn knows the matter and how to reach the owner', () => {
  it('on the dashboard-only box, nothing reaches the owner away from the Dojo', async () => {
    await seedBox(false);
    live.bridge = false;
    await keepPermits();
    const { recall, ctxText } = await coordinatorTurn('the client wants the shoot moved up to March 12 (box one)');
    expect(ctxText).toContain('Nothing reaches');
    expect(ctxText).toContain('away from the Dojo on this box.');
    everyBox(recall, ctxText);
  });

  it('on the iMessage-only box, the matter comes back and the text door is named', async () => {
    await seedBox(true);
    live.bridge = true;
    await keepPermits();
    const { recall, ctxText } = await coordinatorTurn('the client wants the shoot moved up to March 12 (box two)');
    expect(recall).toContain('Film permit');
    expect(recall).toContain('Location booking');
    // The talent line says nothing about the spring campaign, so the Project Only scope leaves it out.
    expect(recall).not.toContain('Talent contract');
    expect(ctxText).toContain('- iMessage text:');
    everyBox(recall, ctxText);
  });

  it('saved at Open Book, the same contact gets the dentist line back, so Project Only is what keeps it out', async () => {
    await seedBox(true, 'open_book');
    live.bridge = true;
    await keepPermits();
    const { recall } = await coordinatorTurn('the client wants the shoot moved up to March 12 (box open book)');
    expect(recall).toContain('Dentist');
  });

  it('on the mail and dashboard box, a month-old waiting mail comes back and the mail door is named', async () => {
    await seedBox(true);
    live.bridge = false;
    mailBox(true);
    const mail = insertMessage({
      agentId: AGENT, role: 'user', channel: 'email', senderId: 'office@example.com', authorized: false,
      content: '[SOURCE: GMAIL NOTIFICATION] ' + 'A notice from the film office landed in the mailbox. '.repeat(2),
      inboundMeta: JSON.stringify({
        channel: 'email', sender: 'office@example.com',
        emailSubject: 'Film permit for the campaign shoot',
        emailSnippet: 'The permit for the shoot is for 20 March.',
      }),
    });
    mockDb.current!.prepare('UPDATE messages SET created_at = created_at - 30 * 86400000 WHERE id = ?').run(mail.id);
    // The session began after the mail: recall skips whatever the view still carries, and rows this
    // short never trim the view on their own, so the boundary is what puts the month-old mail out of it.
    mockDb.current!.prepare("UPDATE agents SET session_started_at = '2026-12-10 00:00:00' WHERE id = ?").run(AGENT);
    await runBackfill();
    // Short on purpose so they get no vector: only the mail's own words can be found by meaning.
    for (let i = 0; i < 150; i++) insertMessage({ agentId: AGENT, role: 'assistant', content: `noted ${i}` });
    const { recall, ctxText } = await coordinatorTurn('the client wants the shoot moved up to March 12 (box three)');
    expect(recall).toContain('Subject: Film permit for the campaign shoot');
    const lines = ctxLines(ctxText);
    expect(lines.some((l) => l.startsWith('- Mail:'))).toBe(true);
    expect(lines.some((l) => l.startsWith('- iMessage text:'))).toBe(false);
    everyBox(recall, ctxText);
  });

  it('on the box with everything set up, every door is named and the phone call is among them', async () => {
    await seedBox(true);
    live.bridge = true;
    phoneServiceOn();
    mailBox(true);
    teamsBox();
    await keepPermits();
    const { recall, ctxText } = await coordinatorTurn('the client wants the shoot moved up to March 12 (box four)');
    const doorLines = ctxLines(ctxText).filter((l) => l.startsWith('- '));
    expect(doorLines).toHaveLength(6);
    expect(doorLines.some((l) => l.startsWith('- Phone call:'))).toBe(true);
    everyBox(recall, ctxText);
  });
});
