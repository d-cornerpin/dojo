// A secret never reaches a stored summary: the one door (`generateSummary`) blanks every secret shape from the
// finished text, the model's own words and the pasted owner's words alike.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));
// The small writer's free-memory gate (not this file's subject) reads the machine's Ollama: free memory is plenty here.
vi.mock('../../agent/local-model-fit.js', async (orig) => ({ ...(await orig<object>()), freeWriterWindowTokens: async () => Number.MAX_SAFE_INTEGER }));

interface Scripted { content: string; stopReason: string }
const script: Scripted[] = [];
vi.mock('../../agent/model.js', () => ({
  callModel: async () => {
    const next = script.shift() ?? { content: 'unscripted', stopReason: 'end_turn' };
    return { content: next.content, toolCalls: [], inputTokens: 0, outputTokens: 0, stopReason: next.stopReason };
  },
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { REDACTED_CREDENTIAL, forgetHandedCredentialValues, noteHandedCredentialValues } from '../../credentials/secret-values.js';
import { buildLeafSummaryInput } from '../compaction.js';
import { getMessagesByIds } from '../store.js';
import { generateSummary } from '../summarize.js';
import { estimateTokens } from '../budget.js';
import { longTalk } from './helpers/long-talk.js';

const AGENT = 'agent-summary-redact';
const MODEL = 'test-summary-writer';
/** Secret shapes the redaction tests of `src/inspect` already use; synthetic, never real. */
const KEY = `sk-ant-api03-${'a1B2c3D4'.repeat(5)}`;
const GH = `ghp_${'x1Y2z3'.repeat(6)}`;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Summary Redact', 'idle')").run(AGENT);
  script.length = 0;
});
afterEach(() => { forgetHandedCredentialValues(); mockDb.current?.close(); mockDb.current = null; });

const storeOwner = (content: string, id: string): number =>
  insertMessage({ id, agentId: AGENT, role: 'user', lane: 'owner', content, senderId: 'owner', channel: 'dashboard' }).seq;

describe('a summary never holds a key', () => {
  it('depth 0: a key the model repeats in its own words comes back blanked', async () => {
    storeOwner(`My sign-in key is ${KEY}. Please store it safely for the setup.`, 'owner-key');
    insertMessage({ id: 'assistant-1', agentId: AGENT, role: 'assistant', content: 'Acknowledged.', lane: 'owner', channel: 'dashboard' });
    const input = buildLeafSummaryInput(getMessagesByIds(['owner-key', 'assistant-1']));
    script.push({ content: `Fact: the owner wrote his sign-in key as ${KEY}.`, stopReason: 'end_turn' });
    const res = await generateSummary({ content: input, depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).not.toContain(KEY);
    expect(res.text).not.toContain('sk-ant-api03');
    expect(res.text).toContain(REDACTED_CREDENTIAL);
    expect(res.tokenCount).toBe(estimateTokens(res.text));
  });

  it('depth 1: a github token the merge repeats in its own words comes back blanked', async () => {
    const input = `<summary id="s1" depth="0" conversation="owner chat" earliest="Oct 1, 2026, 09:00 AM" latest="Oct 1, 2026, 10:00 AM">\nThe owner shared a sign-in token with the agent so it could test the sign-in page.\n</summary>`;
    script.push({ content: `The owner shared the token ${GH} for the sign-in test.`, stopReason: 'end_turn' });
    const res = await generateSummary({ content: input, depth: 1, targetTokens: 1000, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).not.toContain(GH);
    expect(res.text).toContain(REDACTED_CREDENTIAL);
  });

  it('depth 0: a github token the 300-character cut would slice comes back with no ghp_ piece', async () => {
    const lead = 'alpha '.repeat(48) + 'beta ';   // 293 characters: the token starts here and runs past the 300 limit
    const seq = storeOwner(`${lead}${GH} and a few plain words after it`, 'owner-gh-cut');
    const input = buildLeafSummaryInput(getMessagesByIds(['owner-gh-cut']));
    script.push({ content: `Preference: said:#${seq}`, stopReason: 'end_turn' });
    const res = await generateSummary({ content: input, depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).not.toContain('ghp_');
  });

  it('depth 0: a handed value the 300-character cut would slice comes back with no piece of it', async () => {
    const value = 'kvrdqwnzxhtfmplygsboceaj';   // 24 letters, no known shape
    noteHandedCredentialValues(AGENT, [value]);
    const lead = 'word '.repeat(58);   // 290 characters: the value starts ten characters before the 300 limit
    const seq = storeOwner(`${lead}${value} and a few plain words after it`, 'owner-held-cut');
    const input = buildLeafSummaryInput(getMessagesByIds(['owner-held-cut']));
    script.push({ content: `Preference: said:#${seq}`, stopReason: 'end_turn' });
    const res = await generateSummary({ content: input, depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).not.toContain(value.slice(0, 6));
  });

  it('a summary that holds no secret comes back byte for byte as the model wrote it', async () => {
    const written = 'Preference: every invoice as a PDF attachment.';
    script.push({ content: written, stopReason: 'end_turn' });
    const res = await generateSummary({
      content: longTalk('The owner said he wants every invoice sent to the accounts mailbox as a PDF attachment, and he repeated that a Word document is never acceptable to him.'),
      depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).toBe(written);
    expect(res.tokenCount).toBe(estimateTokens(written));
  });
});
