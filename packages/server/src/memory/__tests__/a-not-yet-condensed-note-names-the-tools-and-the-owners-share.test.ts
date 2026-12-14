// The note that stands in for rows leaving view says who spoke and which tools ran, in counts and tool names only:
// no word any sender wrote, no tool's answer, no tool call's arguments. Driven through `writeUncondensedPlaceholders`.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../embeddings.js', () => ({ generateEmbedding: async () => new Float32Array([1, 0, 0, 0]), queueEmbedding: () => {}, storeEmbedding: async () => {}, refreshEmbedding: () => {} }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));
vi.mock('../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 1000 }));
vi.mock('../../vault/archive.js', () => ({ archiveMessagesBeforeCompaction: () => 'archive-1', isDreamerIgnored: () => false, getArchiveHighWaterMark: () => null }));
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'Summary: the depot crew logged the seals on crate 7 and filed the manifests.', toolCalls: [], usage: {} }),
  getContextWindow: () => 32_000, getModelOutputCap: () => 4096, getProviderCeilingTokens: () => null,
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { writeUncondensedPlaceholders, replaceUncondensedPlaceholders } from '../out-of-view.js';
import { withLock } from '../../db/with-lock.js';
import { __resetBrakesForTests } from '../compaction-brakes.js';
import { __resetSummaryWriterHealthForTests } from '../writer.js';

const AGENT = 'agent-note-text';
const WRITER = 'model-note-text';
const T0 = Date.UTC(2026, 9, 1, 15, 0, 0);
const db = (): Database.Database => mockDb.current!;

/** Every note standing for `through`'s rows, oldest first. */
const notes = (): string[] => (db().prepare("SELECT content FROM summaries WHERE agent_id = ? AND kind = 'uncondensed' ORDER BY earliest_at, id").all(AGENT) as Array<{ content: string }>).map((r) => r.content);
const write = async (through: number): Promise<number> => withLock(`compact:${AGENT}`, () => writeUncondensedPlaceholders(AGENT, through));
const setClock = (id: string, at: number): void => db().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(at, id);
const seqOf = (): number => (db().prepare('SELECT MAX(seq) AS seq FROM messages WHERE agent_id = ?').get(AGENT) as { seq: number }).seq;

beforeEach(() => {
  __resetBrakesForTests(); __resetSummaryWriterHealthForTests();
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  db().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p-note', 'Cloud', 'openai-compatible', 'api_key')").run();
  db().prepare(`INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled, input_cost_per_m, output_cost_per_m)
                VALUES (?, 'p-note', 'writer', 'Writer', 32000, 4096, '["text","tools"]', 1, 0.1, 0.4)`).run(WRITER);
  db().prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, 'Depot Reader', 'idle', ?, '{}')").run(AGENT, WRITER);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const ownerAsk = (t: number, text: string): string =>
  insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', channel: 'dashboard', turnNumber: t, content: text }).id;

const assistantToolUse = (name: string, args: Record<string, unknown>): string =>
  insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', turnNumber: 1, content: JSON.stringify([{ type: 'tool_use', id: `tu_${name}`, name, input: args }]) }).id;

const toolResult = (body: string): string =>
  insertMessage({ agentId: AGENT, role: 'tool', lane: 'owner', turnNumber: 1, content: JSON.stringify([{ type: 'tool_result', content: body }]) }).id;

/** Give the seeded rows two-minute steps from T0, oldest first. */
const spread = (): void => {
  const ids = db().prepare('SELECT id FROM messages WHERE agent_id = ? ORDER BY seq').all(AGENT) as Array<{ id: string }>;
  ids.forEach((r, i) => setClock(r.id, T0 + i * 120_000));
};

describe('the not-yet-condensed note names the tools that ran and the owner\'s share', () => {
  it('the note ends with the owner share and the tools, most used first', async () => {
    for (let t = 1; t <= 5; t++) ownerAsk(t, `Ask number ${t}.`);
    for (const name of ['web_fetch', 'web_fetch', 'web_fetch', 'file_read', 'file_read']) assistantToolUse(name, { path: 'crate' });
    for (let t = 1; t <= 2; t++) toolResult('an answer came back');
    spread();
    expect(await write(seqOf())).toBeGreaterThan(0);
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatch(
      /^\[Not yet condensed\] \d+ messages from .+, \w{3} \d{1,2}, \d{4}, \d\d:\d\d\s[AP]M UTC[+-]\d\d:\d\d to \w{3} \d{1,2}, \d{4}, \d\d:\d\d\s[AP]M UTC[+-]\d\d:\d\d: 5 from the owner\. Tools used: web_fetch x3, file_read x2\. The originals are kept and searchable\.$/,
    );
  });

  it('the note carries no word the owner wrote, no tool answer and no tool call arguments', async () => {
    ownerAsk(1, 'ZEBRAFISH is the password to the north bay.');
    assistantToolUse('web_fetch', { url: 'PLATYPUS.internal.example' });
    toolResult('KUMQUAT arrived in the south bay');
    ownerAsk(2, 'Anything else?');
    await write(seqOf());
    const note = notes()[0];
    expect(note).not.toMatch(/ZEBRAFISH|PLATYPUS|KUMQUAT/);
    expect(note).not.toMatch(/password|north bay|south bay|internal/);
  });

  it('a tool name that is not a plain identifier is not listed', async () => {
    assistantToolUse('web_fetch', {});
    assistantToolUse('Web Fetch', {});
    assistantToolUse('FileRead', {});
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', turnNumber: 1, content: 'plain text, no blocks' });
    await write(seqOf());
    expect(notes()[0]).toMatch(/Tools used: web_fetch x1\./);
    expect(notes()[0]).not.toMatch(/Web Fetch|FileRead/);
  });

  it('tools used most often come first, equally used ones alphabetically, and only the first eight names', async () => {
    for (const name of ['web_fetch', 'web_fetch', 'web_fetch']) assistantToolUse(name, {});
    for (const name of ['alpha_tool', 'alpha_tool', 'beta_tool', 'beta_tool']) assistantToolUse(name, {});
    for (const name of ['foxtrot_tool', 'delta_tool', 'golf_tool', 'echo_tool', 'charlie_tool', 'hotel_tool']) assistantToolUse(name, {});
    ownerAsk(6, 'That is all.');
    await write(seqOf());
    const note = notes()[0];
    expect(note).toMatch(
      /Tools used: web_fetch x3, alpha_tool x2, beta_tool x2, charlie_tool x1, delta_tool x1, echo_tool x1, foxtrot_tool x1, golf_tool x1\. The originals are kept and searchable\.$/,
    );
    expect(note).not.toMatch(/hotel_tool/);
  });

  it('rows with no owner message and no tool call give the short sentence', async () => {
    insertMessage({ agentId: AGENT, role: 'user', lane: 'events', originIntent: 'tracker', turnNumber: 1, content: 'a tracker notice' });
    insertMessage({ agentId: AGENT, role: 'system', lane: 'events', originIntent: 'tracker', turnNumber: 1, content: 'a second notice' });
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'events', turnNumber: 1, content: 'plain text, no blocks' });
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'events', turnNumber: 1, content: 'and another' });
    spread();
    expect(await write(seqOf())).toBeGreaterThan(0);
    expect(notes()[0]).toMatch(/^\[Not yet condensed\] \d+ messages from .+, \w{3} \d{1,2}, \d{4}, \d\d:\d\d\s[AP]M UTC[+-]\d\d:\d\d to \w{3} \d{1,2}, \d{4}, \d\d:\d\d\s[AP]M UTC[+-]\d\d:\d\d\. The originals are kept and searchable\.$/);
    for (const note of notes()) expect(note).not.toMatch(/from the owner|Tools used/);
  });

  it('a note rewritten over the same rows is the same text', async () => {
    for (let t = 1; t <= 3; t++) ownerAsk(t, `Ask ${t}.`);
    assistantToolUse('web_fetch', { path: 'crate' });
    const through = seqOf();
    expect(await write(through)).toBeGreaterThan(0);
    const before = notes();
    db().prepare("DELETE FROM summary_messages WHERE message_id IN (SELECT id FROM messages WHERE agent_id = ?)").run(AGENT);
    db().prepare("DELETE FROM summary_parents WHERE summary_id IN (SELECT id FROM summaries WHERE agent_id = ?)").run(AGENT);
    db().prepare('DELETE FROM summaries WHERE agent_id = ?').run(AGENT);
    expect(await write(through)).toBeGreaterThan(0);
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toBe(before[0]);
  });

  it('a real summary replaces the note, leaving none', async () => {
    for (let t = 1; t <= 3; t++) ownerAsk(t, `Ask ${t}.`);
    assistantToolUse('web_fetch', {});
    await write(seqOf());
    expect(notes()).toHaveLength(1);
    expect(await replaceUncondensedPlaceholders(AGENT)).toBe(1);
    expect(notes()).toHaveLength(0);
  });
});
