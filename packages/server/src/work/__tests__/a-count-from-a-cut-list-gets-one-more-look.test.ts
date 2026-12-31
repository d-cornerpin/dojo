// Whole turns in which the reply counts or rules out what the turn read only in part; the agent and the verdicts are scripted.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => '../../agent/v2/__tests__/helpers/scripted-turn.js');
vi.mock('../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../agent/model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../agent/runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());

import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../home.js';
import { db, model } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { installJudgment } from '../../agent/decision-hooks.js';
import { call, count, openDesk, ownerSays, requestState, turn } from './helpers/contact-desk.js';

const FOURTEEN = 'You have 14 receipts.';
const asks: string[][] = [];
let more = true;
beforeEach(async () => {
  openDesk();
  more = true;
  asks.length = 0;
  installJudgment(async (purpose, a) => {
    if (purpose !== 'reply_claims') return null;
    asks.push(Object.keys(a.questions));
    return Object.fromEntries(Object.keys(a.questions).map((k) => [k, k === 'claims_all_of_it' && String((a.state as { reply: string }).reply) === FOURTEEN]));
  });
  const accounts = await import('../../google/accounts.js');
  const google = await import('../../google/tools-read.js');
  vi.spyOn(accounts, 'listGoogleAccounts').mockImplementation((kind) => kind === 'agent'
    ? [{ id: 'g1', email: 'agent@example.com', connected: true, enabledServices: ['gmail'] }] as never : []);
  vi.spyOn(google, 'searchMailForAccount').mockImplementation(async (_a, query) => ({
    ok: true, total: 1, unfetched: [], ...(more && !String(query).includes('all') ? { nextPageToken: 'more' } : {}), items: [{
      id: 'x1', from: 'Pat', to: '', subject: 'More may match', dateSortMs: Date.now(), dateDisplay: 'Today', snippet: 'could not read', read: true,
    }],
  }) as never);
});
afterEach(() => { vi.restoreAllMocks(); });

const search = (query: string) => call('email_search', { query, limit: 5, days: 0 });
const said = () => db().prepare("SELECT content FROM messages WHERE role = 'assistant' AND content NOT LIKE '[{%' ORDER BY seq").pluck().all();
const steers = () => count("messages WHERE role = 'system' AND content LIKE '%did not read everything%'");

it('a count from a cut list goes back once with the line that says so, and only the better answer is sent', async () => {
  const id = await ownerSays('How many receipts do I have?');
  await turn(search('receipt'), { content: FOURTEEN }, search('all receipts'), { content: 'You have 158 receipts.' });
  expect([said(), requestState(id), model.calls.length, steers()]).toEqual([['You have 158 receipts.'], 'done', 4, 1]);
  expect(db().prepare("SELECT content FROM messages WHERE role = 'system' AND content LIKE '%did not read everything%'").pluck().get()).toContain('email_search: More may match in [agent Gmail]');
  expect(asks.filter((q) => q.includes('claims_all_of_it'))).toHaveLength(1);
});

it.each([FOURTEEN, '', '[no-reply]'])('the note met with "%s" sends the held words once, with no third look', async (next) => {
  const id = await ownerSays('How many receipts do I have?');
  await turn(search('receipt'), { content: FOURTEEN }, { content: next }, { content: next });
  expect([said(), requestState(id), steers()]).toEqual([[FOURTEEN], 'done', 1]);
});

it('nothing is asked and nothing is held when the search read everything, whatever the mails themselves say', async () => {
  more = false;
  await ownerSays('How many receipts do I have?');
  await turn(search('receipt'), { content: FOURTEEN });
  expect([said(), model.calls.length, asks.flat().includes('claims_all_of_it')]).toEqual([[FOURTEEN], 2, false]);
});

it('a later search with the same tool that read everything settles it', async () => {
  await ownerSays('How many receipts do I have?');
  await turn(search('receipt'), search('all receipts'), { content: FOURTEEN });
  expect([said(), model.calls.length, asks.flat().includes('claims_all_of_it')]).toEqual([[FOURTEEN], 3, false]);
});

it('the same cut search made twice is still a cut one', async () => {
  await ownerSays('How many receipts do I have?');
  await turn(search('receipt'), search('receipt'), { content: FOURTEEN }, { content: '[no-reply]' });
  expect([said(), steers()]).toEqual([[FOURTEEN], 1]);
});

it('a count from a file read in part goes back once, and one from the whole file does not', async () => {
  const file = path.join(homeDir(), 'receipts.txt');
  fs.writeFileSync(file, 'a receipt\n'.repeat(20));
  await ownerSays('How many receipts are in the file?');
  await turn(call('file_read', { path: file, limit: 14 }), { content: FOURTEEN }, { content: '[no-reply]' });
  expect([said(), steers()]).toEqual([[FOURTEEN], 1]);
  await ownerSays('And now?');
  await turn(call('file_read', { path: file }), { content: FOURTEEN });
  expect(steers()).toBe(1);
});

it('a count that a later command took over the whole file goes out at once, and one it did not bring goes back', async () => {
  const file = path.join(homeDir(), 'receipts.txt');
  fs.writeFileSync(file, Array.from({ length: 20 }, (_, i) => `${i + 1},${i < 14 ? 'receipt' : 'letter'}\n`).join(''));
  const after = (limit: number, script: string) => turn(call('file_read', { path: file, limit }), call('shell', { script }), { content: FOURTEEN }, { content: '[no-reply]' });
  await ownerSays('How many receipts are in the file?');
  await after(16, `grep -c receipt ${file}`);
  expect([said(), steers()]).toEqual([[FOURTEEN], 0]);
  await ownerSays('And now?');
  await after(15, `head -14 ${file}`);   // the row numbered 14, shown already, is no count
  expect(steers()).toBe(1);
});
