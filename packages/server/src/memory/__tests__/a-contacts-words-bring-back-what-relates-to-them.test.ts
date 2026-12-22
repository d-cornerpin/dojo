// ════════════════════════════════════════════════════════════════════════════════════
// A memory carries the matter it belongs to, so the memories of one matter come back together.
//
//  1. The `matter` property is stored as the tag `matter:<name>`, in the same words each time.
//  2. A `matter:` tag handed in by hand is replaced by that one tag.
//  3. A correction keeps the matter of the entry it replaces.
//  4. A save under a new matter name says which matter names exist already.
//  5. A recalled memory brings the other memories of its matter back with it.
//  6. A recalled person row comes back the way its door read it: the owner's words bare, every other
//     person's words inside a fence, platform rows as they stand.
//  7. The search of a contact's, a call's, a notice's or the owner's own turn is about the rows that turn
//     answers, not about the owner's newest row elsewhere.
//
// The embedding backend is a stubbed `fetch` that answers by the words the text holds; nothing leaves
// the process.
// ════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));
// The save asks a decision model whether the text is a promise; here it never is.
vi.mock('../../work/obligation-memory.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isObligationNote: async () => false,
}));
// The assembled turn: the tool list has a fixed size and no model is called.
vi.mock('../../tools/tool-docs.js', () => ({
  measureAgentToolPayloadTokens: async () => 1000,
}));
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'x', toolCalls: [], usage: {} }),
  getContextWindow: () => windowNow.value,
  getModelOutputCap: () => 4096,
  getProviderCeilingTokens: () => null,
}));

import { runMigrations } from '../../db/migrations.js';
import { executeVaultRemember } from '../../vault/tools.js';
import { createEntry } from '../../vault/store.js';
import { renderRecallLane, renderRecalledBlock, retrieveByMeaning } from '../recall-lane.js';
import { generateEmbedding } from '../embeddings.js';
import { insertMessage } from '../message-store.js';
import { assembleContext } from '../assembler.js';
import { servedIds } from '../served-ask.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { callUtteranceText, inboundIMessageText } from '../../tools/inbound-fences.js';

const AGENT = 'agent-matter';
const MODEL = 'model-matter';
const windowNow = { value: 200000 };
let tmpDir: string;

/** The word stub scores one number per word here: 1 when the text holds the word, else 0. */
const WORDS = ['permit', 'shoot', 'campaign', 'march', 'booking', 'talent', 'dentist', 'hoa', 'fence', 'lawyer'];

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-matter-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const text = String(JSON.parse(init.body).prompt).toLowerCase();
    const embedding = [...WORDS.map((w) => (text.includes(w) ? 1 : 0)), 0.01];
    return { ok: true, status: 200, json: async () => ({ embedding }), text: async () => '' } as unknown as Response;
  });
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Keeper', 'idle')").run(AGENT);
  db.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
    .run(JSON.stringify({ provider: 'ollama', model: 'word-embedder' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const db = (): Database.Database => mockDb.current!;

const tagsOf = (like: string): string[] => {
  const row = db().prepare('SELECT tags FROM vault_entries WHERE content LIKE ?').get(like) as { tags: string } | undefined;
  expect(row, `no entry matches ${like}`).toBeDefined();
  return JSON.parse(row!.tags) as string[];
};

const PERMIT = 'Film permit for the spring campaign shoot: 20 March at the pier; a date change costs $2,400.';
const PERMIT_FIXED = 'Film permit for the spring campaign shoot: 21 March at the pier; a date change costs $2,400.';

describe('a memory names the matter it belongs to', () => {
  it('saves the matter as a tag, in the same words each time', async () => {
    const saved = await executeVaultRemember(AGENT, {
      content: 'Film permit for the shoot is for 20 March.',
      type: 'fact',
      matter: 'Spring  Campaign shoot ',
    });
    expect(saved).toMatch(/^Remembered/);
    expect(tagsOf('%Film permit for the shoot%')).toContain('matter:spring campaign shoot');
  });

  it('takes the matter from the property, not from a tag handed in by hand', async () => {
    const saved = await executeVaultRemember(AGENT, {
      content: 'Pier held all day for the two actors; one day only.',
      type: 'fact',
      tags: ['matter:other', 'city'],
      matter: 'spring campaign shoot',
    });
    expect(saved).toMatch(/^Remembered/);
    const tags = tagsOf('%Pier held all day%');
    expect(tags).toContain('city');
    expect(tags).toContain('matter:spring campaign shoot');
    expect(tags).not.toContain('matter:other');
  });

  it('a correction keeps the matter of the entry it replaces', async () => {
    const older = await createEntry({ agentId: AGENT, type: 'fact', content: PERMIT, tags: ['matter:spring campaign shoot'] });
    const newer = await createEntry({ agentId: AGENT, type: 'fact', content: PERMIT_FIXED });
    expect(newer.id).not.toBe(older.id);
    expect(tagsOf('%21 March at the pier%')).toContain('matter:spring campaign shoot');
    expect((db().prepare('SELECT is_obsolete AS o FROM vault_entries WHERE content LIKE ?').get('%20 March at the pier%') as { o: number }).o)
      .toBe(1);
  });

  it('a save under a new matter name says which matter names exist already', async () => {
    await createEntry({ agentId: AGENT, type: 'fact', content: PERMIT, tags: ['matter:spring campaign shoot'] });
    const saved = await executeVaultRemember(AGENT, {
      content: 'Talent contract signed for one day.',
      type: 'fact',
      matter: 'spring shoot',
    });
    expect(saved).toMatch(/^Remembered/);
    expect(saved).toContain('These matter names exist already: spring campaign shoot');
    expect(tagsOf('%Talent contract signed%')).toContain('matter:spring shoot');
  });

  it('a matter that shares no word with an existing one gets no name list', async () => {
    await createEntry({ agentId: AGENT, type: 'fact', content: PERMIT, tags: ['matter:spring campaign shoot'] });
    const saved = await executeVaultRemember(AGENT, {
      content: 'Garden table moved to the porch.',
      type: 'fact',
      matter: 'garden',
    });
    expect(saved).toMatch(/^Remembered/);
    expect(saved).not.toContain('matter names exist');
    expect(tagsOf('%Garden table moved%')).toContain('matter:garden');
  });

  it('a save under a matter name that already exists gets no name list', async () => {
    await createEntry({ agentId: AGENT, type: 'fact', content: PERMIT, tags: ['matter:spring campaign shoot'] });
    const saved = await executeVaultRemember(AGENT, {
      content: 'Crew call for the shoot is at noon.',
      type: 'fact',
      matter: 'spring campaign shoot',
    });
    expect(saved).toMatch(/^Remembered/);
    expect(saved).not.toContain('matter names exist');
  });

  it('a malformed tags value does not stop a save under a new matter name', async () => {
    const older = await createEntry({ agentId: AGENT, type: 'fact', content: PERMIT, tags: ['matter:spring campaign shoot'] });
    db().prepare(`UPDATE vault_entries SET tags = 'not json' WHERE id = ?`).run(older.id);
    const saved = await executeVaultRemember(AGENT, {
      content: 'Roof leak is over the garage.',
      type: 'fact',
      matter: 'roof leak',
    });
    expect(saved).toMatch(/^Remembered/);
    expect(saved).not.toContain('matter names exist');
    expect(tagsOf('%Roof leak%')).toContain('matter:roof leak');
  });
});

describe('the siblings of one matter render beside the memory that recalls them', () => {
  const TALENT = 'Talent contract: two actors, one day only.';

  it('a sibling renders as its own line after the ordinary line', () => {
    const render = renderRecallLane({
      agentId: AGENT, includeVault: true, excludeIds: new Set(),
      msgHits: [], alreadyAnsweredAskIds: new Set(),
      vaultHits: [
        { id: 'v-permit', type: 'fact', content: PERMIT, citation: null },
        { id: 'v-talent', type: 'fact', content: TALENT, citation: null, matter: 'spring campaign shoot' },
      ],
    });
    const text = renderRecalledBlock(render!.payload!)!;
    expect(text).toContain('(same matter: spring campaign shoot) Talent contract');
    expect(text.indexOf('[vault:fact]')).toBeLessThan(text.indexOf('(same matter: spring campaign shoot)'));
  });

  it('the siblings have their own cap, so six ordinary and eight siblings render five and six lines', () => {
    const render = renderRecallLane({
      agentId: AGENT, includeVault: true, excludeIds: new Set(),
      msgHits: [], alreadyAnsweredAskIds: new Set(),
      vaultHits: [
        ...Array.from({ length: 6 }, (_unused, i) =>
          ({ id: `v-plain-${i}`, type: 'fact', content: `Plain fact ${i} about the pier.`, citation: null })),
        ...Array.from({ length: 8 }, (_unused, i) =>
          ({ id: `v-sib-${i}`, type: 'fact', content: `Sibling fact ${i} of the shoot.`, citation: null, matter: 'spring campaign shoot' })),
      ],
    });
    const lines = renderRecalledBlock(render!.payload!)!.split('\n');
    expect(lines.filter((l) => l.startsWith('- [vault:'))).toHaveLength(5);
    expect(lines.filter((l) => l.startsWith('- (same matter:'))).toHaveLength(6);
  });

  it('the payload carries the ordinary hits ids only', () => {
    const render = renderRecallLane({
      agentId: AGENT, includeVault: true, excludeIds: new Set(),
      msgHits: [], alreadyAnsweredAskIds: new Set(),
      vaultHits: [
        { id: 'v-permit', type: 'fact', content: PERMIT, citation: null },
        { id: 'v-talent', type: 'fact', content: TALENT, citation: null, matter: 'spring campaign shoot' },
      ],
    });
    expect(render!.payload!.vaultIds).toEqual(['v-permit']);
  });
});

describe('a recalled memory brings back the other memories of its matter', () => {
  const MATTER = 'matter:spring campaign shoot';
  const LOCATION = 'Location booking for the campaign shoot: the pier is held all day.';
  const TALENT = 'Talent contract: two actors, one day only.';
  const DENTIST = 'Dentist booking in March: cleaning at 9.';

  const recalledBy = async (query: string) => {
    const [turn] = await retrieveByMeaning(
      AGENT, [{ text: query, embedding: await generateEmbedding(query, { agentId: AGENT }) }],
      {
        kinds: ['message'], includeVault: true, includeArchives: false, excludeIds: new Set(),
        perQuery: { message: 8, summary: 2, vault: 6 },
      },
    );
    return turn;
  };

  it('the words that recall one memory also recall the memories of its matter', async () => {
    await createEntry({ agentId: AGENT, type: 'fact', content: PERMIT, tags: [MATTER] });
    await createEntry({ agentId: AGENT, type: 'fact', content: LOCATION, tags: [MATTER] });
    await createEntry({ agentId: AGENT, type: 'fact', content: TALENT, tags: [MATTER] });
    await createEntry({ agentId: AGENT, type: 'fact', content: DENTIST });

    const { vaultHits } = await recalledBy('permit');
    expect(vaultHits.filter((h) => h.matter === undefined).map((h) => h.content)).toEqual([PERMIT]);
    const siblings = vaultHits.filter((h) => h.matter !== undefined);
    expect(siblings.map((h) => h.matter)).toEqual(['spring campaign shoot', 'spring campaign shoot']);
    expect(siblings.map((h) => h.content).sort()).toEqual([LOCATION, TALENT].sort());

    const render = renderRecallLane({
      agentId: AGENT, includeVault: true, excludeIds: new Set(),
      msgHits: [], alreadyAnsweredAskIds: new Set(), vaultHits,
    });
    expect(renderRecalledBlock(render!.payload!)!).toContain('(same matter: spring campaign shoot) Talent contract');
  });

  it('one hit brings at most four of the other memories of its matter', async () => {
    await createEntry({ agentId: AGENT, type: 'fact', content: PERMIT, tags: [MATTER] });
    for (const word of ['shoot', 'campaign', 'march', 'booking', 'talent', 'dentist', 'hoa']) {
      await createEntry({
        agentId: AGENT, type: 'fact', content: `Sibling note for the file, the ${word} part.`, tags: [MATTER],
      });
    }
    const { vaultHits } = await recalledBy('permit');
    expect(vaultHits.filter((h) => h.matter !== undefined)).toHaveLength(4);
  });
});

describe('a recalled person row comes back the way its door read it', () => {
  const blockOf = (ids: string[]): string | null => {
    const render = renderRecallLane({
      agentId: AGENT, includeVault: true, excludeIds: new Set(),
      msgHits: ids.map((sourceId) => ({ sourceId })), alreadyAnsweredAskIds: new Set(), vaultHits: [],
    });
    return render === null ? null : renderRecalledBlock(render.payload!);
  };

  /** A contact's text as the ingest door stores it: the platform's notice line over the fenced words. */
  const contactText = (): string => insertMessage({
    agentId: AGENT, role: 'user', channel: 'imessage', senderId: '+15550001111',
    content: '[SOURCE: IMESSAGE FROM Coordinator] ' + inboundIMessageText(false, 'Coordinator', 'the shoot moved up'),
  }).id;

  /** A mail row as the watcher stores it: the notice in the content, the mail's own words in the meta. */
  const mail = (subject: string, extra: Record<string, unknown> = {}): string => insertMessage({
    agentId: AGENT, role: 'user', channel: 'email', senderId: 'office@example.com',
    content: '[SOURCE: GMAIL NOTIFICATION] ' + 'A notice sentence about a dentist. '.repeat(5),
    inboundMeta: JSON.stringify({
      channel: 'email', sender: 'office@example.com', emailSubject: subject,
      emailSnippet: 'The permit for the shoot is for 20 March.', ...extra,
    }),
  }).id;

  it('a recalled mail row comes back with its subject, not the notice', () => {
    const block = blockOf([mail('Film permit')])!;
    expect(block).toContain('Subject: Film permit');
    expect(block).not.toContain('NOTIFICATION');
  });

  it('an answered contact text comes back as an answered pair, its words inside a fence', () => {
    const askId = contactText();
    const answerId = insertMessage({ agentId: AGENT, role: 'assistant', content: 'I will check the permit.' }).id;
    db().prepare('UPDATE messages SET answer_message_id = ? WHERE id = ?').run(answerId, askId);
    const block = blockOf([askId])!;
    expect(block).toContain('you were asked:');
    expect(block).toContain('[EXTERNAL text message');
    expect(block).toContain('the shoot moved up');
    expect(block).not.toContain('SOURCE');
  });

  it('an unanswered contact text comes back as a line, its words inside a fence', () => {
    const block = blockOf([contactText()])!;
    expect(block).toContain('[EXTERNAL text message');
    expect(block).toContain('the shoot moved up');
    expect(block).not.toContain('SOURCE');
  });

  it('an old contact text stored before the doors fenced still comes back inside a fence', () => {
    const id = insertMessage({
      agentId: AGENT, role: 'user', channel: 'imessage', senderId: '+15550001111',
      content: '[SOURCE: IMESSAGE FROM Coordinator] the shoot moved up',
      inboundMeta: JSON.stringify({ channel: 'imessage', sender: '+15550001111', relation: 'known_contact' }),
    }).id;
    const block = blockOf([id])!;
    expect(block).toContain('[EXTERNAL text message');
    expect(block).toContain('the shoot moved up');
    expect(block).not.toContain('SOURCE');
  });

  it("the owner's own text comes back bare, as it was written", () => {
    const id = insertMessage({
      agentId: AGENT, role: 'user', channel: 'imessage', senderId: '+15550001111',
      content: inboundIMessageText(true, '+15550001111', 'the shoot moved up'),
      inboundMeta: JSON.stringify({ channel: 'imessage', sender: '+15550001111', relation: 'owner' }),
    }).id;
    const block = blockOf([id])!;
    expect(block).toContain('the shoot moved up');
    expect(block).not.toContain('[EXTERNAL');
  });

  it('an answered old contact text comes back as an answered pair, its words inside a fence', () => {
    const askId = insertMessage({
      agentId: AGENT, role: 'user', channel: 'imessage', senderId: '+15550001111',
      content: '[SOURCE: IMESSAGE FROM Coordinator] the shoot moved up',
      inboundMeta: JSON.stringify({ channel: 'imessage', sender: '+15550001111', relation: 'known_contact' }),
    }).id;
    const answerId = insertMessage({ agentId: AGENT, role: 'assistant', content: 'I will check the permit.' }).id;
    db().prepare('UPDATE messages SET answer_message_id = ? WHERE id = ?').run(answerId, askId);
    const block = blockOf([askId])!;
    expect(block).toContain('you were asked:');
    expect(block).toContain('[EXTERNAL text message');
    expect(block).toContain('the shoot moved up');
    expect(block).not.toContain('SOURCE');
  });

  it('an engine row is still not shown', () => {
    const id = insertMessage({ agentId: AGENT, role: 'user', lane: 'events', content: '[SOURCE: SCHEDULER] run' }).id;
    expect(blockOf([id])).toBeNull();
  });

  it('a door fence is the same on every reading', () => {
    const unansweredId = contactText();
    const askId = contactText();
    const answerId = insertMessage({ agentId: AGENT, role: 'assistant', content: 'I will check the permit.' }).id;
    db().prepare('UPDATE messages SET answer_message_id = ? WHERE id = ?').run(answerId, askId);
    const first = blockOf([unansweredId, askId])!;
    expect(blockOf([unansweredId, askId])).toBe(first);
    expect(first).toContain('[EXTERNAL text message');
  });

  it('a sender nobody approved comes back fenced as information, not as orders', () => {
    const contactId = contactText();
    const mailId = mail('Wire request', { authorized: false });
    const block = blockOf([contactId, mailId])!;
    expect(block).toContain('Subject: Wire request');
    expect(block.indexOf('[EXTERNAL email')).toBeLessThan(block.indexOf('Subject: Wire request'));
    const heads = (kind: string): string => block.split('\n').find((l) => l.includes(`[EXTERNAL ${kind}`))!;
    expect(heads('email')).not.toContain('addressed to you');
    expect(heads('text message')).toContain('addressed to you');
  });

  it("an owner's confirmed forward shows the third party's words inside the fence, the owner's words bare", () => {
    const id = mail('Fwd: Film permit', {
      relation: 'owner', accountKind: 'agent', ownerWords: 'Please hold the pier for us.',
      ownerWordsAt: 1, emailAccount: 'agent@example.com',
    });
    const block = blockOf([id])!;
    expect(block.indexOf('[EXTERNAL email')).toBeGreaterThanOrEqual(0);
    expect(block.indexOf('Subject: Fwd: Film permit')).toBeGreaterThan(block.indexOf('[EXTERNAL email'));
    expect(block.indexOf('Please hold the pier for us.')).toBeGreaterThan(block.indexOf('[END EXTERNAL email'));
    expect(block).not.toContain('The permit for the shoot is for 20 March.');
  });

  it("an approved contact's mail comes back without the addressed-to-you head", () => {
    const block = blockOf([mail('Film permit')])!;
    expect(block.split('\n').find((l) => l.includes('[EXTERNAL email'))!).not.toContain('addressed to you');
  });
});

describe('the search of a turn asks about the row that turn answers', () => {
  const CONTEXT_WINDOW = windowNow.value;
  const COORDINATOR = '+15550001111';
  const MATTER = 'matter:spring campaign shoot';
  const LOCATION = 'Location booking for the campaign shoot: the pier is held all day.';
  const TALENT = 'Talent contract: two actors, one day only.';
  const DENTIST = 'Dentist booking in March: cleaning at 9.';
  const HOA = 'HOA fence dispute, hearing in March: the lawyer says send a certified letter.';

  beforeEach(() => {
    const d = db();
    d.prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://localhost:8000/v1')").run();
    d.prepare(
      `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
       VALUES (?, 'p', 'ds4-local', 'DS4', ?, 4096, '["tools","thinking"]', 1)`,
    ).run(MODEL, CONTEXT_WINDOW);
    d.prepare("UPDATE agents SET model_id = ?, config = '{}' WHERE id = ?").run(MODEL, AGENT);
    // The Coordinator is listed at dont_overshare: a Project Only turn is shown only what relates to the
    // project, so the matter's other memories could not ride along at all.
    d.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('imessage_approved_senders', JSON.stringify([
      { address: COORDINATOR, name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'dont_overshare' },
      { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' },
      { address: '+15550003333', name: 'Friend', is_primary: false, sharing_level: 'dont_overshare' },
    ]));
    d.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('twilio_voice_approved_callers', JSON.stringify([
      { address: '+15550002222', name: 'Friend', is_primary: false, sharing_level: 'cautious' },
      { address: COORDINATOR, name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'dont_overshare' },
    ]));
  });

  const plant = async (): Promise<void> => {
    await createEntry({ agentId: AGENT, type: 'fact', content: PERMIT, tags: [MATTER] });
    await createEntry({ agentId: AGENT, type: 'fact', content: LOCATION, tags: [MATTER] });
    await createEntry({ agentId: AGENT, type: 'fact', content: TALENT, tags: [MATTER] });
    await createEntry({ agentId: AGENT, type: 'fact', content: DENTIST });
    await createEntry({ agentId: AGENT, type: 'fact', content: HOA });
  };

  /** The owner's newest row, a minute before the turn's row: what the search asks when it ignores that row. */
  const ownerAskedBefore = (): void => {
    const id = insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', content: 'book the dentist' }).id;
    db().prepare(`UPDATE messages SET sent_at = datetime('now','-1 minute') WHERE id = ?`).run(id);
  };

  /** One assembled turn and its recall block. A notice turn carries no root: its turn record names the row. */
  const recallOf = async (rowId: string, address: Record<string, unknown>, conversationId: string, noticeTurn?: number): Promise<string> => {
    const ctx = openTurnContext(AGENT);
    ctx.address = address as never;
    if (noticeTurn === undefined) {
      ctx.root = { kind: 'ask', id: rowId, sourceMessageId: rowId, conversationId: null };
    } else {
      ctx.turnNumber = noticeTurn;
      db().prepare(`INSERT INTO turns (agent_id, turn_number, kind, subject_kind, source_message_id, answered, effectful_calls, started_at)
                    VALUES (?, ?, NULL, 'none', ?, 0, 0, datetime('now'))`).run(AGENT, noticeTurn, rowId);
    }
    ctx.conversationId = conversationId;
    const text = (await assembleContext(AGENT, MODEL)).recallLane ?? '';
    endTurnContext(AGENT);
    return text;
  };

  const contactRow = (text: string): string => insertMessage({
    agentId: AGENT, role: 'user', channel: 'imessage', senderId: COORDINATOR, authorized: true,
    content: '[SOURCE: IMESSAGE FROM Coordinator] ' + inboundIMessageText(false, 'Coordinator', text),
  }).id;

  /** A call as the voice door stores it: the fenced utterance, the call's own lines after it. */
  const callRow = (said = 'the client wants the shoot moved up'): string => insertMessage({
    agentId: AGENT, role: 'user', channel: 'phone', senderId: COORDINATOR, authorized: true,
    content: '[SOURCE: PHONE CALL FROM Coordinator]\n\n'
      + callUtteranceText(COORDINATOR, 'Coordinator', said)
      + '\n\nCall SID: CA1\nTo: +15550003333\nDirection: inbound\nTheir Name: Coordinator\nPurpose: \nCallback: +15550003333',
  }).id;

  const coordinatorTurn = (conversationId: string, text: string): Promise<string> =>
    recallOf(contactRow(text), { kind: 'person', isOwner: false, senderId: COORDINATOR, inboundChannel: 'imessage', name: 'Coordinator' }, conversationId);

  it('a contact text is searched by their words, not by the owner newest row', async () => {
    await plant();
    ownerAskedBefore();
    const block = await coordinatorTurn('conv-words-text', 'the client wants the shoot moved up to March 12');
    expect(block).toContain('Film permit');
    expect(block).toContain('Location booking');
    expect(block).toContain('Talent contract');
    expect(block).not.toContain('Dentist');
  });

  it('short words still carry the saved description of the sender', async () => {
    await plant();
    ownerAskedBefore();
    const block = await coordinatorTurn('conv-words-short', 'can we do the 12th instead?');
    expect(block).toContain('Film permit');
  });

  it('a call searches nothing: its view holds the call, not a recall', async () => {
    await plant();
    ownerAskedBefore();
    const block = await recallOf(callRow('about the fence hearing, what did the lawyer say'), { kind: 'person', isOwner: false, senderId: COORDINATOR, inboundChannel: 'phone', name: 'Coordinator' }, 'conv-words-call');
    // A phone turn takes the call view (memory/pm-view.ts); the search that ran on calls is gone.
    expect(block).toBe('');
  });

  it('a notice turn is searched by the mail its notice brought', async () => {
    await plant();
    ownerAskedBefore();
    const rowId = insertMessage({
      agentId: AGENT, role: 'user', channel: 'email', senderId: 'office@example.com',
      content: '[SOURCE: GMAIL NOTIFICATION] A new mail arrived from office@example.com.',
      inboundMeta: JSON.stringify({
        channel: 'email', sender: 'office@example.com',
        emailSubject: 'Shoot moved up', emailSnippet: 'The permit for the shoot is for 20 March.',
      }),
    }).id;
    const block = await recallOf(rowId, { kind: 'notification', isOwner: false, senderId: null, inboundChannel: 'email', name: '' }, 'conv-words-notice', 7);
    expect(block).toContain('Film permit');
  });

  it("the owner's own turn is still searched by their own words", async () => {
    await plant();
    const rowId = insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', content: "what's the plan for March?" }).id;
    const block = await recallOf(rowId, { kind: 'person', isOwner: true, inboundChannel: 'dashboard' }, 'conv-words-owner');
    expect(block).toContain('Film permit');
    expect(block).toContain('Dentist');
    expect(block).toContain('HOA');
  });

  it('an outbound call to the owner searches nothing either', async () => {
    await plant();
    const rowId = insertMessage({
      agentId: AGENT, role: 'user', channel: 'phone', senderId: '+15550009999', authorized: true,
      content: '[SOURCE: PHONE CALL FROM Owner]\n\nHello?\n\nCall SID: CA1\nTo: +15550009999\n'
        + 'Direction: outbound\nTheir Name: Dentist\nPurpose: fence decision\nCallback: +15550003333',
    }).id;
    const block = await recallOf(rowId, { kind: 'person', isOwner: true, inboundChannel: 'phone' }, 'conv-words-owner-call');
    expect(block).toBe('');
  });

  it("the owner's own turn is searched by every row of his it serves", async () => {
    await plant();
    const ownerRow = (text: string): string => insertMessage({
      agentId: AGENT, role: 'user', channel: 'imessage', senderId: '+15550009999', authorized: true,
      conversationId: 'conv-own', content: '[SOURCE: IMESSAGE FROM Owner] ' + text,
      inboundMeta: JSON.stringify({ channel: 'imessage', authorized: true, sender: '+15550009999', relation: 'owner' }),
    }).id;
    const first = ownerRow('what did the lawyer say about the fence');
    const second = ownerRow('and the permit for the shoot');
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'person', isOwner: true, senderId: '+15550009999', inboundChannel: 'imessage', name: 'Owner' } as never;
    ctx.root = { kind: 'ask', id: first, sourceMessageId: first, conversationId: null };
    ctx.conversationId = 'conv-own';
    expect(servedIds(AGENT)).toEqual([first, second]);
    const block = (await assembleContext(AGENT, MODEL)).recallLane ?? '';
    endTurnContext(AGENT);
    expect(block).toContain('HOA fence dispute');
    expect(block).toContain('Film permit');
  });
});
