// Whole turns that set fields of a Mac window through the real tool over the stand-in program. The app may take a value back
// while the reply is being written: the reply is held once, with the field named. Everything else goes out as it is.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());
vi.mock('../../system-control.js', async (orig) => ({ ...(await orig<object>()), applescriptRun: async () => 'sent' }));

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'mac-late-'));
vi.stubEnv('DOJO_HOME', home);
const { standIn } = await import('../../tools/__tests__/mac-window.js');
const { mode, lines } = standIn(home);
const { runMigrations } = await import('../../../db/migrations.js');
const { submitUserMessage } = await import('../../../gateway/routes/chat.js');
const { clearPlatformConfigCache } = await import('../../../config/platform.js');
const { installJudgment } = await import('../../decision-hooks.js');
const { closeHelper } = await import('../../mac/helper.js');
const { endTurnContext } = await import('../../turn-context.js');
const { runV2Turn } = await import('../loop.js');
const { AGENT, db, freshDesk, model } = await import('./helpers/scripted-turn.js');

const DONE = 'The city is set.', FIXED = 'The app put the city back; it needs your yes.', TOLD = 'the app took back what you set';
let calls = 0;
const call = (name: string, args: object) => ({ toolCalls: [{ id: `call-${++calls}`, name, arguments: args as Record<string, unknown> }] });
const mac = (action: string, rest: object = {}) => call('mac_control', { action, ...rest });
const results = () => (db().prepare("SELECT content FROM messages WHERE role = 'tool' ORDER BY seq").pluck().all() as string[]).map((row) => JSON.parse(row)[0].content as string);
/** A control's ID as the newest result shows it, read when the call is made. */
const id = (name: string) => ({ enumerable: true, get: () => new RegExp(`\\[(r\\d+)\\] [^\\n]*"${name}"`).exec(results().at(-1) ?? '')?.[1] });
const on = (action: string, name: string, rest: object = {}) => call('mac_control', Object.defineProperty({ action, ...rest }, 'ref', id(name)));
const fill = (...names: string[]) => mac('fill', { fields: names.map((n) => Object.defineProperty({ text: 'Rome 7' }, 'ref', id(n))) });
const city = () => on('type', 'City', { text: 'Rome' });
/** A person's hand stops the call once; from then on the agent goes on beside them. */
const person = () => ({ ...on('type', 'Hotel', { text: 'Inn' }), during: async () => mode('person') });
/** The app does this by itself while the agent writes. */
const app = (how: string) => ({ during: async () => mode(how) });
const steers = () => db().prepare("SELECT content FROM messages WHERE role = 'system' AND content LIKE '%took back%'").pluck().all() as string[];
const record = () => JSON.parse(db().prepare('SELECT detail FROM tool_receipts ORDER BY rowid DESC').pluck().get() as string);
const sent = () => db().prepare("SELECT content FROM messages WHERE role = 'assistant' AND content IN (?, ?) ORDER BY seq").pluck().all(DONE, FIXED);
const looks = () => lines('asks').filter((l) => JSON.parse(l).op === 'held').length;
async function turn(...script: typeof model.script) {
  await submitUserMessage(AGENT, 'Set the city.');
  model.script.push(...script);
  await runV2Turn(AGENT);
}
beforeEach(() => {
  endTurnContext(AGENT);
  closeHelper();
  freshDesk(runMigrations);
  clearPlatformConfigCache();
  installJudgment(async () => null);
  mode('ok');
  fs.writeFileSync(home + '/asks', '');
});
afterAll(() => { closeHelper(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }); });

it.each([['corrected', FIXED], ['written again', DONE]])('a value the app took back holds the reply once, and the reply %s goes out', async (_how, second) => {
  await turn(mac('state'), city(), { content: DONE, ...app('took-back') }, { content: second });
  expect(model.calls).toHaveLength(4);
  expect(sent().at(-1)).toBe(second);
  expect(steers()).toHaveLength(1);
  expect(steers()[0]).toMatch(/the app took back what you set[\s\S]*textbox "City"/);
  expect(record()).toEqual({ set: 'type 0 of 1: ', error: 'not as asked: textbox "City"' });
});
it('taken back before a later act, it is told in that result, once, and the reply is not held', async () => {
  await turn(mac('state'), city(), { ...mac('state'), ...app('took-back') }, mac('state'), { content: FIXED });
  expect(results().map((r) => r.includes(TOLD))).toEqual([false, false, true, false]);
  expect([steers(), model.calls.length]).toEqual([[], 5]);
});
it('before a press it is told with that press, and what the press changes is not told', async () => {
  await turn(mac('state'), fill('City', 'Hotel'), { ...on('click', 'Review'), ...app('took-back City') }, { content: FIXED, ...app('took-back') });
  expect(results().at(-1)).toContain(TOLD);
  expect(results().at(-1)!.split(TOLD)[1]).not.toContain('Hotel');
  expect(steers()).toEqual([]);
});
it.each([
  ['the app writes the value its own way', [city], 'formats', 1],
  ['the window is gone because the form was saved', [city], 'window-gone', 1],
  ['nothing was set', [], 'took-back', 0],
  ['the agent set it back on purpose', [city, () => on('type', 'City', { text: '' })], 'ok', 1],
  ['the app is slow to answer', [city], 'slow', 1],
  ['the agent pressed Send, which empties the form', [city, () => on('click', 'Review')], 'took-back', 0],
  ['the agent sent it by AppleScript', [city, () => call('applescript_run', { script: 'tell application "Trips" to send' })], 'took-back', 0],
  ['another choice of a radio group', ['Standard', 'Express'].flatMap((n) => [() => mac('state', { query: 'radio' }), () => on('check', n, { checked: true })]), 'ok', 1],
  ['a person works beside the agent', [city, person], 'took-back', 0],
  ['only the case of the letters was changed', [city, () => on('type', 'City', { text: 'ROME' })], 'took-back', 1],
])('silent: %s', async (_what, acts, how, asked) => {
  let before = 0;
  await turn(mac('state'), ...acts.map((a) => a()), { content: DONE, during: async () => { before = looks(); mode(how); } });
  expect([sent(), steers(), model.calls.length]).toEqual([[DONE], [], 2 + acts.length]);
  expect(results().join()).not.toContain(TOLD);
  expect(results().filter((r) => r.startsWith('Error'))).toHaveLength(how === 'took-back' && _what.includes('person') ? 1 : 0);
  expect(looks() - before).toBe(asked);
}, 20000);
it('silent: the reply that says so already, after the agent read it in a result', async () => {
  await turn(mac('state'), city(), { ...mac('apps'), ...app('took-back') }, { content: FIXED });
  expect([sent(), steers()]).toEqual([[FIXED], []]);
});
it.each([1, 10, 20])('%i fields cost one question to the helper before the reply', async (size) => {
  const texts = ['City', 'Airport', 'Hotel', 'Street', 'Region', 'Country', 'Carrier', 'Train', 'Platform', 'Gate', 'Email', 'Note', 'Password'];
  const fields = [...texts.map((n) => [n, { text: '7' }] as const), ['Amount', { text: '7.00' }] as const, ['Paper size', { option: 'A4' }] as const,
    ...['Send a proof', 'Live preview', 'Notify me', 'Automatic renewals', 'Rush order'].map((n) => [n, { checked: true }] as const)].filter(([n]) => n !== 'Live preview');
  const batch = fields.slice(0, size).map(([n, v]) => Object.defineProperty({ ...v }, 'ref', id(n)));
  let before = 0;
  await turn(mac('state', { query: 'use ' }), mac('fill', { fields: batch }), { content: DONE, during: async () => { before = looks(); } });
  expect(results().at(-1)).toMatch(/^\d+ of \d+ fields set and read back\./);
  expect([before, looks() - before]).toEqual([1, 1]);
});
