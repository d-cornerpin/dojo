// A contact's saved sharing level is one lookup: who the sender is on that channel's list, and the level of
// the person the turn serves. Being on one channel's list grants nothing on another; the owner is never scoped.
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
import { openTurnContext, endTurnContext, type TurnRoot } from '../../agent/turn-context.js';
import { sharingFor, turnSharing } from '../../services/channel-safe-senders.js';
import { createEntry, semanticSearch } from '../../vault/store.js';
import { generateEmbedding } from '../embeddings.js';
import { assembleContext } from '../assembler.js';
import { insertMessage } from '../message-store.js';
import { messageLaneOf } from '../message-lane-tag.js';
import { inboundIMessageText } from '../../tools/inbound-fences.js';
import { runBackfill } from '../backfill.js';

const AGENT = 'agent-t67b';
const MODEL = 'model-t67b';
const CONTEXT_WINDOW = 200000;
const windowNow = { value: 200000 };
/** Every text the word stub was asked to embed, in order. */
const asked: string[] = [];

function seedModel(): void {
  const db = mockDb.current!;
  db.prepare(
    "INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p','P','openai-compatible','api_key','http://localhost:8000/v1')",
  ).run();
  db.prepare(
    `INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled)
     VALUES (?, 'p', 'ds4-local', 'DS4', ?, 4096, '["tools","thinking"]', 1)`,
  ).run(MODEL, CONTEXT_WINDOW);
  db.prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, ?, 'idle', ?, '{}')")
    .run(AGENT, 'T67b', MODEL);
}
/** The word stub: one number per word, 1 when the embedded text holds the word, else 0. */
const WORDS = ['permit', 'shoot', 'campaign', 'march', 'booking', 'talent', 'dentist', 'hoa', 'fence', 'lawyer'];
const P = 'Film permit for the spring campaign shoot: 20 March at the pier; a date change costs $2,400.';
const D = 'Dentist booking in March: cleaning at 9.';
const H = 'HOA fence dispute, hearing in March: the lawyer says send a certified letter.';
let embedderDown = false;
let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-sharing-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  embedderDown = false;
  asked.length = 0;
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    if (embedderDown) return { ok: false, status: 503, json: async () => ({}), text: async () => 'down' } as unknown as Response;
    const prompt = String(JSON.parse(init.body).prompt);
    asked.push(prompt);
    const text = prompt.toLowerCase();
    const embedding = WORDS.map((w) => (text.includes(w) ? 1 : 0)).concat(0.01);
    return { ok: true, status: 200, json: async () => ({ embedding }), text: async () => '' } as unknown as Response;
  });
  const db = mockDb.current;
  seedModel();
  db.prepare('DELETE FROM messages WHERE agent_id = ?').run(AGENT);
  db.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
    .run(JSON.stringify({ provider: 'ollama', model: 'old-embedder' }));
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('imessage_approved_senders', JSON.stringify([
    { address: '+15550001111', name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'project_only' },
    { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' },
    { address: '+15550003333', name: 'Friend', is_primary: false, sharing_level: 'dont_overshare' },
  ]));
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run('twilio_voice_approved_callers', JSON.stringify([
    { address: '+15550002222', name: 'Friend', is_primary: false, sharing_level: 'cautious' },
  ]));
});

afterEach(() => {
  vi.unstubAllGlobals();
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('a contact turn recalls only what their level allows', () => {
  it('sharingFor: a sender on the iMessage list is answered with their record', () => {
    expect(sharingFor('imessage', '+15550001111')).toEqual({
      name: 'Coordinator', description: 'spring campaign', sharing_level: 'project_only',
    });
  });

  it('sharingFor: the owner entry on the list is null', () => {
    expect(sharingFor('imessage', '+15550009999')).toBeNull();
  });

  it('sharingFor: being on one channel list grants nothing on another', () => {
    expect(sharingFor('phone', '+15550002222')?.sharing_level).toBe('cautious');
    expect(sharingFor('sms', '+15550002222')).toBeNull();
  });

  it('sharingFor: an unknown channel is null', () => {
    expect(sharingFor('dashboard', 'owner')).toBeNull();
  });

  it('turnSharing: a person turn on a listed sender carries that sender level', () => {
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'person', isOwner: false, senderId: '+15550001111', inboundChannel: 'imessage', name: 'Coordinator' } as never;
    expect(turnSharing(AGENT)?.sharing_level).toBe('project_only');
  });

  it('turnSharing: a person on no list falls back to dont_overshare with their name', () => {
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'person', isOwner: false, senderId: '+15550007777', inboundChannel: 'imessage', name: 'Coordinator' } as never;
    expect(turnSharing(AGENT)).toEqual({ name: 'Coordinator', description: undefined, sharing_level: 'dont_overshare' });
  });

  it('turnSharing: the owner, an engine turn and no open turn are all null', () => {
    const ctx = openTurnContext(AGENT);
    ctx.address = { kind: 'person', isOwner: true, senderId: '+15550001111', inboundChannel: 'imessage', name: 'Coordinator' } as never;
    expect(turnSharing(AGENT)).toBeNull();
    ctx.address = { kind: 'engine', isOwner: false, senderId: '+15550001111', inboundChannel: 'imessage', name: 'Coordinator' } as never;
    expect(turnSharing(AGENT)).toBeNull();
    endTurnContext(AGENT);
    expect(turnSharing(AGENT)).toBeNull();
  });

  describe('turnSharing: an engine turn that serves a person request', () => {
    const ENGINE = { kind: 'engine', isOwner: false, senderId: null, inboundChannel: 'engine', name: '' } as never;
    const TEXT = "what's the plan for March?";

    /** The two rows a served request can point at: a contact's iMessage row and the owner's dashboard row. */
    const rows = (): { contact: string; owner: string } => ({
      contact: insertMessage({
        agentId: AGENT, role: 'user', channel: 'imessage', senderId: '+15550001111', authorized: true,
        content: '[SOURCE: IMESSAGE FROM x] ' + inboundIMessageText(false, 'x', TEXT),
      }).id,
      owner: insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', content: TEXT }).id,
    });

    const sharingForRoot = (root: TurnRoot | null) => {
      const ctx = openTurnContext(AGENT);
      ctx.address = ENGINE;
      ctx.root = root;
      return turnSharing(AGENT);
    };

    it('serves a listed contact: it carries that contact level', () => {
      const { contact } = rows();
      expect(sharingForRoot({ kind: 'ask', id: contact, sourceMessageId: contact, conversationId: null })?.sharing_level)
        .toBe('project_only');
    });

    it('serves the owner: it is null', () => {
      const { owner } = rows();
      expect(sharingForRoot({ kind: 'ask', id: owner, sourceMessageId: owner, conversationId: null })).toBeNull();
    });

    it('serves no message: it is null', () => {
      expect(sharingForRoot({ kind: 'engine', id: 'x', sourceMessageId: null })).toBeNull();
    });

    it('serves a message that is gone: it is null', () => {
      expect(sharingForRoot({ kind: 'ask', id: 'gone', sourceMessageId: 'gone', conversationId: null })).toBeNull();
    });
  });

  describe('semanticSearch: mustRelateTo', () => {
    const plant = async (): Promise<void> => {
      await createEntry({ agentId: AGENT, type: 'fact', content: P, tags: ['matter:spring campaign shoot'] });
      await createEntry({ agentId: AGENT, type: 'fact', content: D });
      await createEntry({ agentId: AGENT, type: 'fact', content: H });
    };
    const contents = (rows: Array<{ content: string }>): string[] => rows.map((r) => r.content).sort();

    it('keeps only the memories that also relate to the given text', async () => {
      await plant();
      const mustRelateTo = { vector: await generateEmbedding('spring campaign'), line: 0.35 };
      const scoped = await semanticSearch('march', { agentId: AGENT, personalOnly: true, minSimilarity: 0.45, mustRelateTo });
      expect(contents(scoped)).toEqual([P]);
      const all = await semanticSearch('march', { agentId: AGENT, personalOnly: true, minSimilarity: 0.45 });
      expect(contents(all)).toEqual([D, P, H].sort());
    });

    it('the embedder down: the text fallback puts nothing forward when told what to relate to', async () => {
      await plant();
      const mustRelateTo = { vector: await generateEmbedding('spring campaign'), line: 0.35 };
      embedderDown = true;
      expect(await semanticSearch('march', { agentId: AGENT, personalOnly: true, mustRelateTo })).toEqual([]);
      const text = await semanticSearch('march', { agentId: AGENT, personalOnly: true });
      expect(contents(text)).toEqual([D, P, H].sort());
    });
  });

  describe('the recall of a turn follows the sharing scope of the person it serves', () => {
    const CONTACT = '+15550001111';
    const ASK = "what's the plan for March?";

    /** One assembled turn: its blocks, and how many times the recall searched for the ask during it. */
    const turnFor = async (senderId: string | null, conversationId: string, rowId?: string): Promise<{ text: string; commitments: string; vault: string; searched: number }> => {
      const id = rowId ?? (senderId
        ? insertMessage({
            agentId: AGENT, role: 'user', channel: 'imessage', senderId, authorized: true,
            content: '[SOURCE: IMESSAGE FROM x] ' + inboundIMessageText(false, 'x', ASK),
          })
        : insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', content: ASK })).id;
      const ctx = openTurnContext(AGENT);
      ctx.address = (senderId
        ? { kind: 'person', isOwner: false, senderId, inboundChannel: 'imessage', name: 'Coordinator' }
        : { kind: 'person', isOwner: true, inboundChannel: 'dashboard' }) as never;
      ctx.root = { kind: 'ask', id, sourceMessageId: id, conversationId: null };
      ctx.conversationId = conversationId;
      const before = asked.filter((t) => t.includes('plan for March')).length;
      const built = await assembleContext(AGENT, MODEL);
      const text = built.recallLane ?? '';
      const vault = built.messages
        .filter((m) => messageLaneOf(m) === 'lane.vault')
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n');
      endTurnContext(AGENT);
      return {
        text,
        commitments: built.openCommitmentsLane ?? '',
        vault,
        searched: asked.filter((t) => t.includes('plan for March')).length - before,
      };
    };

    /** One open commitment on the work board, planted the way the spine holds one. */
    const seedCommitment = (id: string, title: string): void => {
      const at = Date.now();
      mockDb.current!.prepare(
        `INSERT INTO work (id, kind, agent_id, requester, requester_id, root_kind, root_id,
                           state, intent, wakes, closes_thread, title, opened_at, updated_at,
                           closed_at, provenance)
         VALUES (?, 'commitment', ?, 'agent', ?, 'commitment', ?, 'open', 'commitment', 0, 0, ?, ?, ?, NULL, 'live')`,
      ).run(id, AGENT, AGENT, `turn:${id}`, title, at, at);
    };

    /** A summary of two matters at once: the word March is what lets the ask find it. */
    const plantSummary = (): void => {
      mockDb.current!.prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
                               VALUES ('sum-two-topics', ?, 0, 'leaf', ?, 5, datetime('now'), datetime('now'))`)
        .run(AGENT, 'The spring campaign shoot and the HOA hearing in March were discussed.');
    };

    const plantAll = async (): Promise<string> => {
      await createEntry({ agentId: AGENT, type: 'fact', content: P, tags: ['matter:spring campaign shoot'] });
      await createEntry({ agentId: AGENT, type: 'fact', content: D });
      await createEntry({ agentId: AGENT, type: 'fact', content: H });
      return insertMessage({
        agentId: AGENT, role: 'user', channel: 'imessage', senderId: CONTACT, authorized: true,
        content: '[SOURCE: IMESSAGE FROM x] ' + inboundIMessageText(false, 'x', ASK),
      }).id;
    };

    it('two owner turns on the same row: the second is answered from the cache', async () => {
      const row = await plantAll();
      expect((await turnFor(null, 'conv-a', row)).searched).toBeGreaterThan(0);
      expect((await turnFor(null, 'conv-a', row)).searched).toBe(0);
    });

    it('two Project Only turns on the same row: the second is answered from the cache', async () => {
      const row = await plantAll();
      expect((await turnFor(CONTACT, 'conv-b', row)).searched).toBeGreaterThan(0);
      expect((await turnFor(CONTACT, 'conv-b', row)).searched).toBe(0);
    });

    it('the owner turn, then the Project Only turn: the contact turn searches again', async () => {
      const row = await plantAll();
      expect((await turnFor(null, 'conv-c', row)).searched).toBeGreaterThan(0);
      expect((await turnFor(CONTACT, 'conv-c', row)).searched).toBeGreaterThan(0);
    });

    it('the Project Only turn, then the owner turn: the owner turn searches again', async () => {
      const row = await plantAll();
      expect((await turnFor(CONTACT, 'conv-d', row)).searched).toBeGreaterThan(0);
      expect((await turnFor(null, 'conv-d', row)).searched).toBeGreaterThan(0);
    });

    const contactRow = (senderId: string): string => insertMessage({
      agentId: AGENT, role: 'user', channel: 'imessage', senderId, authorized: true,
      content: '[SOURCE: IMESSAGE FROM x] ' + inboundIMessageText(false, 'x', ASK),
    }).id;
    const holds = (text: string) => ({ P: text.includes('Film permit'), D: text.includes('Dentist'), H: text.includes('HOA') });

    it('a Project Only contact is shown only what relates to their project', async () => {
      const row = await plantAll();
      expect(holds((await turnFor(CONTACT, 'conv-1', row)).text)).toEqual({ P: true, D: false, H: false });
    });

    it("a Don't Over-Share contact is shown every related memory", async () => {
      await plantAll();
      const row = contactRow('+15550003333');
      expect(holds((await turnFor('+15550003333', 'conv-2', row)).text)).toEqual({ P: true, D: true, H: true });
    });

    it("the owner's turn is shown every related memory", async () => {
      const row = await plantAll();
      expect(holds((await turnFor(null, 'conv-3', row)).text)).toEqual({ P: true, D: true, H: true });
    });

    it('the embedder down: the Project Only turn is shown nothing, the owner still gets the text fallback', async () => {
      const row = await plantAll();
      embedderDown = true;
      expect(holds((await turnFor(CONTACT, 'conv-4', row)).text)).toEqual({ P: false, D: false, H: false });
      mockDb.current!.prepare('DELETE FROM messages WHERE agent_id = ?').run(AGENT);
      const ownerRow = insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', content: 'Film permit' }).id;
      expect((await turnFor(null, 'conv-5', ownerRow)).text).toContain('Film permit');
    });

    it('the cache: a Project Only turn after an owner turn on the same row is still scoped', async () => {
      const row = await plantAll();
      expect((await turnFor(null, 'conv-cache', row)).text).toContain('Dentist');
      expect((await turnFor(CONTACT, 'conv-cache', row)).text).not.toContain('Dentist');
    });

    it('the cache: an owner turn after a Project Only turn on the same row is not scoped', async () => {
      const row = await plantAll();
      await turnFor(CONTACT, 'conv-cache-2', row);
      expect((await turnFor(null, 'conv-cache-2', row)).text).toContain('Dentist');
    });

    it('a contact is shown the siblings of a memory that passed their scope, and no others', async () => {
      const LOCATION = 'Location booking for the campaign shoot: the pier is held all day.';
      const TALENT = 'Talent contract: two actors, one day only.';
      const LETTER = 'Certified letter sent to the board.';
      await createEntry({ agentId: AGENT, type: 'fact', content: P, tags: ['matter:spring campaign shoot'] });
      await createEntry({ agentId: AGENT, type: 'fact', content: LOCATION, tags: ['matter:spring campaign shoot'] });
      await createEntry({ agentId: AGENT, type: 'fact', content: TALENT, tags: ['matter:spring campaign shoot'] });
      await createEntry({ agentId: AGENT, type: 'fact', content: D });
      await createEntry({ agentId: AGENT, type: 'fact', content: H, tags: ['matter:hoa dispute'] });
      await createEntry({ agentId: AGENT, type: 'fact', content: LETTER, tags: ['matter:hoa dispute'] });
      const row = contactRow(CONTACT);

      const contact = (await turnFor(CONTACT, 'conv-7', row)).text;
      expect(contact).toContain('(same matter: spring campaign shoot) Location booking');
      expect(contact).not.toContain('Talent contract');
      expect(contact).not.toContain('(same matter: hoa dispute)');
      expect(contact).not.toContain('Certified letter');

      const owner = (await turnFor(null, 'conv-7')).text;
      expect(owner).toContain('(same matter: spring campaign shoot) Talent contract');
    });

    it('a contact is not shown a sibling whose vector came from another embedding model', async () => {
      const LOCATION = 'Location booking for the campaign shoot: the pier is held all day.';
      await createEntry({ agentId: AGENT, type: 'fact', content: P, tags: ['matter:spring campaign shoot'] });
      await createEntry({ agentId: AGENT, type: 'fact', content: LOCATION, tags: ['matter:spring campaign shoot'] });
      mockDb.current!.prepare("UPDATE vault_entries SET embedding_model = 'another-embedder' WHERE content = ?")
        .run(LOCATION);
      const row = contactRow(CONTACT);

      const contact = (await turnFor(CONTACT, 'conv-11', row)).text;
      expect(contact).not.toContain('Location booking');

      const owner = (await turnFor(null, 'conv-11')).text;
      expect(owner).toContain('Location booking');
    });

    it('a Project Only contact is shown no summary, even one about their project', async () => {
      const row = await plantAll();
      const sum = mockDb.current!.prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
                                           VALUES (?, ?, 0, 'leaf', ?, 5, datetime('now'), datetime('now'))`);
      sum.run('sum-shoot', AGENT, 'The spring campaign shoot was planned for March.');
      sum.run('sum-hoa', AGENT, 'The HOA hearing in March went badly.');
      await runBackfill();
      const { text } = await turnFor(CONTACT, 'conv-6', row);
      expect(text).not.toContain('summary:');
      expect(text).not.toContain('HOA hearing');
    });

    it('a Project Only turn is shown the count of open commitments and no title', async () => {
      const row = await plantAll();
      seedCommitment('cmt:111111111111', 'Book the dentist');
      const { commitments } = await turnFor(CONTACT, 'conv-8', row);
      expect(commitments).not.toContain('Book the dentist');
      expect(commitments).toContain('1 open commitment');
      expect(commitments).not.toContain('0 newest');
    });

    it('a Project Only turn is shown no summary of another matter, in one that covers both', async () => {
      const row = await plantAll();
      plantSummary();
      await runBackfill();
      const { text } = await turnFor(CONTACT, 'conv-9', row);
      expect(text).not.toContain('HOA hearing');
    });

    it("the owner's turn is shown the commitment titles and every summary", async () => {
      const row = await plantAll();
      seedCommitment('cmt:222222222222', 'Book the dentist');
      plantSummary();
      await runBackfill();
      const { commitments, text } = await turnFor(null, 'conv-10', row);
      expect(commitments).toContain('Book the dentist');
      expect(text).toContain('HOA hearing');
    });

    describe('the vault lane: a Project Only turn is shown no standing pins and no session context', () => {
      const NEVER = 'Never text anyone after 10 pm.';
      const BOILER = 'Session note: the boiler is serviced on Tuesday.';

      /** One permanent rule, one ordinary pin and one session note: all the lane holds besides a recall.
       *  The stub embeds the two wordless texts alike, so the note is kept distinct from the rule. */
      const plantVault = async (): Promise<void> => {
        await createEntry({ agentId: AGENT, type: 'fact', content: NEVER, isPermanent: true, isPinned: true });
        await createEntry({ agentId: AGENT, type: 'fact', content: D, isPinned: true });
        await createEntry({ agentId: AGENT, type: 'fact', content: BOILER, tags: ['session_context'], distinct: true });
      };
      const vaultHolds = (vault: string) => ({
        permanent: vault.includes('Never text anyone'),
        pinned: vault.includes('Dentist booking'),
        session: vault.includes('boiler is serviced'),
      });

      it('the Project Only contact turn holds none of the three', async () => {
        await plantVault();
        expect(vaultHolds((await turnFor(CONTACT, 'conv-vault-1')).vault))
          .toEqual({ permanent: false, pinned: false, session: false });
      });

      it("the owner's turn holds all three", async () => {
        await plantVault();
        expect(vaultHolds((await turnFor(null, 'conv-vault-2')).vault))
          .toEqual({ permanent: true, pinned: true, session: true });
      });

      it("the Don't Over-Share contact's turn holds all three", async () => {
        await plantVault();
        expect(vaultHolds((await turnFor('+15550003333', 'conv-vault-3')).vault))
          .toEqual({ permanent: true, pinned: true, session: true });
      });
    });
  });
});
