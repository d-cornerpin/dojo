// Whole turns that set a field on a local page through the real browser; the page may take it back while the reply is being
// written. The agent and the decision model's verdicts are scripted.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => {
  const home = (globalThis as { __dojoRealHomedir?: () => string }).__dojoRealHomedir;
  if (home && !process.env.PLAYWRIGHT_BROWSERS_PATH) process.env.PLAYWRIGHT_BROWSERS_PATH = home() + '/Library/Caches/ms-playwright';
  return '../../agent/v2/__tests__/helpers/scripted-turn.js';
});
vi.mock('../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../agent/model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../agent/runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../services/safe-senders.js', async (orig) => ({ ...(await orig<object>()), isOwnerIMessageRecipient: (r: string) => r === '+15550100001' }));
vi.mock('../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());

import '../../agent/tools/cat/comms.js';   // first, so that the send tool reads the bridge's status above
import { createServer } from 'node:http';
import path from 'node:path';
import { AGENT, db, model } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { installJudgment } from '../../agent/decision-hooks.js';
import { closeLive, liveBrowser } from '../../agent/browser/live.js';
import { homeDir } from '../../home.js';
import { plantImsg } from '../../services/__tests__/imsg-stand-in.js';
import { call, openDesk, results, turn, writes } from './helpers/contact-desk.js';

const DONE = 'Renewals are off.', FIXED = 'The site turned renewals back on; it needs your yes.', LOGGED = 'The follow-up is on your list.';
const CHOICE = 'Do you want the red one, the green one, or the blue one?';
const PAGE = `<!doctype html><title>Plan</title><form id=f onsubmit="return false"><label>Renewals <input type=checkbox id=r checked></label>
  <label>Phone <input id=p></label><button id=send onclick="p.value=''">Send</button></form>`;
const server = createServer((_, res) => { res.setHeader('Content-Type', 'text/html'); res.end(PAGE); });
const texted = () => db().prepare("SELECT json_extract(payload_json, '$.text') FROM deliveries WHERE tool = 'auto-route' ORDER BY rowid").pluck().all();
const record = () => JSON.parse(db().prepare('SELECT detail FROM tool_receipts ORDER BY rowid DESC').pluck().get() as string);
const steers = () => db().prepare("SELECT content FROM messages WHERE role = 'system' AND content LIKE '%took back%'").pluck().all() as string[];
const judged: string[] = [];

beforeEach(async () => {
  openDesk();
  const imsg = path.join(homeDir(), '.dojo', 'bin', 'imsg');
  plantImsg('exit 0', imsg);
  vi.stubEnv('PATH', `${path.dirname(imsg)}:${process.env.PATH}`);
  judged.length = 0;
  installJudgment(async (purpose, a) => {
    if (purpose !== 'reply_claims') return null;
    const reply = String((a.state as { reply: string }).reply);
    judged.push(reply);
    return Object.fromEntries(Object.keys(a.questions).map((k) => [k, k === 'claims_promise_recorded' && reply === LOGGED]));
  });
  if (!server.listening) await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  writes('ask', 'Please turn renewals off.');
});
afterEach(async () => { await closeLive(AGENT); server.closeAllConnections(); vi.unstubAllEnvs(); });

const browse = (args: Record<string, unknown>) => call('web_browse', args);
const open = () => browse({ action: 'navigate', url: 'http://127.0.0.1:' + (server.address() as { port: number }).port });
/** A control's ID as the newest result shows it, read when the call is made. */
const on = (name: string, args: Record<string, unknown>) => browse({ ...args, get ref() { return new RegExp(`\\[(r\\d+)\\] \\w+ \\\\"${name}`).exec(results().at(-1) ?? '')?.[1]; } });
const off = () => on('Renewals', { action: 'check', checked: false });
/** The page runs this by itself while the agent writes. */
const page = (script: string) => ({ during: () => liveBrowser(AGENT)!.active!.page.evaluate(script) });
const BACK = page('r.checked=true');

it.each([['corrected', FIXED], ['written again', DONE]])('a box the page took back holds the reply once, before any judgment of it, and the reply %s goes out', async (_how, second) => {
  await turn(open(), off(), { content: DONE, ...BACK }, { content: second });
  expect([texted(), judged, model.calls.length]).toEqual([[second], [second], 4]);
  expect(steers()).toHaveLength(1);
  expect(steers()[0]).toContain('checkbox');
  expect(record()).toEqual({ set: 'uncheck 0 of 1: ', error: expect.stringMatching(/^not as asked: checkbox/) });
}, 30000);

it('silence after that does not leave the person with nothing', async () => {
  await turn(open(), off(), { content: DONE, ...BACK }, { content: '' }, { content: FIXED }, { content: FIXED });
  expect(texted()).toEqual([FIXED]);
}, 30000);

it('told in the result of a later look, the agent is not told again and its reply is not held', async () => {
  await turn(open(), off(), { ...browse({ action: 'state' }), ...BACK }, { content: FIXED });
  expect(results().at(-1)).toContain('the page took back what you set');
  expect([texted(), steers(), model.calls.length]).toEqual([[FIXED], [], 4]);
  expect(record().error).toContain('not as asked');
}, 30000);

it('with the turn\'s two holds spent the reply goes out as written, and the record is still put right', async () => {
  await turn(open(), off(), { content: CHOICE }, { content: LOGGED }, { content: DONE, ...BACK }, { content: FIXED });
  expect([texted(), model.calls.length]).toEqual([[DONE], 5]);
  expect(record().error).toContain('not as asked');
}, 30000);

const phone = () => on('Phone', { action: 'type', text: '5035550118' });
it.each([
  ['a box that stayed', [off], ''],
  ['a number the site writes its own way', [phone], "p.value='(503) 555-0118'"],
  ['a form that is gone after it sent itself', [phone], 'f.remove()'],
  ['a form that is emptied and hidden after it sent itself', [phone], 'f.reset();f.hidden=true'],
  ['a field emptied by the agent\'s own Send', [phone, () => on('Send', { action: 'click' })], ''],
  ['a page where nothing was set', [], 'r.checked=false'],
])('%s holds nothing', async (_what, acts, script) => {
  await turn(open(), ...acts.map((a) => a()), { content: DONE, ...page(script || '0') });
  expect([texted(), steers(), model.calls.length]).toEqual([[DONE], [], 2 + acts.length]);
  expect(db().prepare("SELECT COUNT(*) FROM tool_receipts WHERE json_extract(detail, '$.error') IS NULL").pluck().get()).toBe(Math.min(acts.length, 1));
}, 30000);
