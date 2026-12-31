import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
vi.hoisted(() => {
  const home = (globalThis as { __dojoRealHomedir?: () => string }).__dojoRealHomedir;
  if (home && !process.env.PLAYWRIGHT_BROWSERS_PATH)
    process.env.PLAYWRIGHT_BROWSERS_PATH = home() + '/Library/Caches/ms-playwright';
});
import { scratchDojo, MAIN, HELPER } from './scratch-dojo.js';
import { stripOutsideMarks } from '@dojo/shared';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const wake = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: wake }) }));
const { text, home } = await scratchDojo('browser-flow', { 'test.txt': 'fixture bytes' });
const { getFilteredTools } = await import('../surface.js');
const { closeLive, liveBrowser } = await import('../../browser/live.js');
const { browserRouter } = await import('../../../gateway/routes/browser.js');
const { authMiddleware, issueSession } = await import('../../../gateway/middleware/auth.js');
const { openTurnContext, endTurnContext } = await import('../../turn-context.js');
const { computeTurnAddress } = await import('../../v2/turn-address.js');
const app = new Hono();
app.get('/test-session', (c) => c.json(issueSession(c, 'test')));
app.use('/api/*', authMiddleware);
app.route('/api/browser', browserRouter);
const ownerAddress = () =>
  computeTurnAddress({
    counterparty: {
      kind: 'user',
      name: 'Owner',
      relation: 'owner',
      channel: 'dashboard',
      senderId: null,
      threadId: null,
      senderIsAgent: false,
    },
    isEngineTurn: false,
    isNotificationTurn: false,
    inboundChannel: null,
    inboundContext: null,
    autoRoutes: true,
  });

const run = (args: Record<string, unknown>) => text(MAIN, 'web_browse', args);
const source =
  '<!doctype html><html><title>Billing</title><body><label>City<input></label>' +
  '<label>Attach<input type="file" aria-label="Attach"></label><a download="report.txt" href="/file">Report</a>' +
  '<h2 id="price">Loading</h2><script>setTimeout(()=>document.getElementById("price").textContent="Fare 25",120)</script></body></html>';
let waiting = false;
const server = createServer((req, res) => {
  if (req.url === '/slow') {
    waiting = true;
    return;
  }
  if (req.url === '/file') {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Disposition': 'attachment' });
    res.end('fixture bytes');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(source);
});
let url: string;
beforeAll(async () => {
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/';
});
afterAll(async () => {
  endTurnContext(MAIN);
  await closeLive(MAIN);
  if (server.listening) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
function ref(view: string, label: string) {
  const id = stripOutsideMarks(view)
    .split('\n')
    .find((l) => l.includes(label) && l.includes('['))
    ?.match(/\[(r\d+)\]/)?.[1];
  if (!id) throw new Error('No control for ' + label + ' in ' + view);
  return id;
}
it('advertises the new shape for authorized agents and keeps the normal authorization boundary', async () => {
  const schema = getFilteredTools(MAIN).find((t) => t.name === 'web_browse')!.input_schema;
  expect(schema.properties).toHaveProperty('ref');
  expect(getFilteredTools(HELPER).some((t) => t.name === 'web_browse')).toBe(false);
  expect(await run({ action: 'select' })).toMatch(/Error/);
  expect(await run({ action: 'extract' })).toContain('goal');
});
it('passes fenced results through the dispatcher, validates files and delivers privately', async () => {
  const first = await run({ action: 'navigate', url });
  expect(first).toContain('EXTERNAL');
  const { redactText } = await import('../../../inspect/redact.js');
  const { redactDeclaredSecretArgs } = await import('../../../credentials/secret-fields.js');
  await run({ action: 'type', ref: ref(first, 'City'), selector: '', text: 'London' });
  expect(redactText('London ' + url, [MAIN])).toBe('London ' + url);
  expect(JSON.stringify(redactDeclaredSecretArgs('web_browse', { text: 'London', url }))).toContain('London');
  const updated = await run({ action: 'state' });
  const view = await run({ action: 'type', ref: ref(updated, 'City'), text: 'canary-field-value' });
  expect(view).not.toContain('canary-field-value');
  expect(view).toContain('verified');
  const cleared = await run({ action: 'type', ref: ref(view, 'City'), text: '' });
  expect(await liveBrowser(MAIN)!.active!.page.getByLabel('City').inputValue()).toBe('');
  const upload = await run({ action: 'upload', ref: ref(cleared, 'Attach'), path: path.join(home, 'test.txt') });
  expect(upload).toContain('File attached');
  await run({ action: 'click', ref: ref(upload, 'Report') });
  await expect.poll(() => run({ action: 'downloads' })).toContain('ready');
  const id = (await run({ action: 'downloads' })).match(/\b(d[0-9a-f]{8})\b/)![1];
  const dest = path.join(home, 'report.txt');
  expect(await run({ action: 'save_download', download_id: id, destination: dest })).toContain('Saved a new file');
  expect(readFileSync(dest, 'utf8')).toBe('fixture bytes');
  expect(await run({ action: 'save_download', download_id: id, destination: dest })).toContain('Error');
  const { getDb } = await import('../../../db/connection.js');
  const db = getDb();
  const shares = () => db.prepare('SELECT count(*) FROM shared_files').pluck().get();
  const before = shares();
  const turn = openTurnContext(MAIN);
  const owner = ownerAddress();
  turn.address = { ...owner, isOwner: false };
  expect(await run({ action: 'deliver_download', download_id: id })).toContain('owner dashboard');
  turn.address = { ...owner, deliveryChannel: 'email' };
  expect(await run({ action: 'deliver_download', download_id: id })).toContain('save_download');
  turn.address = owner;
  expect(await run({ action: 'deliver_download', download_id: id })).toContain('Private attachment');
  expect(await run({ action: 'deliver_download', download_id: id })).toContain('Already queued');
  expect(shares()).toBe(before);
  expect(db.prepare("SELECT count(*) FROM turn_artifacts WHERE kind='attachment'").pluck().get()).toBe(1);
  endTurnContext(MAIN);
  await closeLive(MAIN);
});
it('ties an authenticated Return and a second independent browser to the right turns', async () => {
  const { getDb } = await import('../../../db/connection.js');
  const db = getDb();
  const owner = ownerAddress(),
    turn = openTurnContext(MAIN);
  turn.address = { ...owner, deliveryChannel: 'sms' };
  await run({ action: 'navigate', url });
  const { startTurn, finalizeTurn } = await import('../../v2/turn-record.js');
  const { insertMessage } = await import('../../../memory/message-store.js');
  const { listActivity, activitySummary } = await import('../../../services/activity.js');
  const { recordDelivery } = await import('../../v2/deliveries.js');
  const { settleOwnerTasks } = await import('../../../work/owner-task.js');
  const start = (id: string | null) =>
    startTurn({
      agentId: MAIN,
      kind: id ? 'engine' : 'user',
      subjectKind: id ? 'engine_event' : 'conv',
      subjectId: id,
      rootKind: null,
      rootId: null,
      sourceMessageId: null,
      convKey: null,
    });
  turn.turnNumber = start(null);
  const paused = await run({ action: 'hand_over', reason: 'Please sign in.' });
  const msg = insertMessage({
    agentId: MAIN,
    role: 'assistant',
    turnNumber: turn.turnNumber,
    content: 'Sign in to retrieve the statement.',
  });
  finalizeTurn(MAIN, turn.turnNumber, 'answered', true, msg.id);
  recordDelivery({ agentId: MAIN, tool: 'dashboard', channel: 'dashboard', messageId: msg.id, outcome: 'delivered' });
  await settleOwnerTasks(MAIN);
  expect(activitySummary().welcome[0]).toMatchObject({
    id: msg.id,
    browser: { reason: 'Please sign in.' },
  });
  expect(turned()).toHaveLength(1);
  function turned() {
    return listActivity({ filter: 'all', q: '', before: null }).items;
  }
  expect(turned()[0].browser!.id).toBe(liveBrowser(MAIN)!.request!.id);
  expect(paused).toContain('paused');
  expect(paused).toContain('to press Continue in browser in the dashboard, then Return to agent');   // he wrote by text
  expect(paused).not.toContain('Activity');   // his chat holds the button too
  expect(await run({ action: 'state' })).toContain('OWNER_ACTIVE');
  expect(liveBrowser(MAIN)?.control.paused).toBe(false);
  const { token } = await (await app.request('/test-session')).json();
  const post = (body: unknown, origin: string, csrf = 'test') =>
    app.request('/api/browser/control', {
      method: 'POST',
      headers: {
        Origin: origin,
        Host: 'localhost',
        'Content-Type': 'application/json',
        Cookie: 'csrf=test; token=' + token,
        'X-CSRF-Token': csrf,
      },
      body: JSON.stringify(body),
    });
  expect((await app.request('/api/browser/status')).status).toBe(401);
  expect(
    (
      await app.request('/api/browser/control', {
        method: 'POST',
        headers: {
          Origin: 'http://dojo.test',
          Host: 'dojo.test',
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ op: 'connect', take: true }),
      })
    ).status,
  ).toBe(403);
  expect((await post({ op: 'connect', take: true }, 'http://localhost', 'wrong')).status).toBe(403);
  expect((await post({ op: 'connect', take: true }, 'https://other.example')).status).toBe(401);
  expect(
    (
      await app.request('/api/browser/control', {
        method: 'POST',
        headers: {
          Origin: 'https://other.example',
          Host: 'localhost',
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ op: 'connect', take: true }),
      })
    ).status,
  ).toBe(403);
  // The id Activity's row carries and the one the chat card reads: either opens the page the agent handed over.
  const status = await (await app.request('/api/browser/status', { headers: { Cookie: 'csrf=test; token=' + token } })).json();
  const row = await post({ op: 'connect', take: true, request: turned()[0].browser!.id }, 'http://localhost');
  expect(await row.json()).toMatchObject({ ok: true });
  const { data } = await (await post({ op: 'connect', take: true, request: status.data.request.id }, 'http://localhost')).json();
  expect(data.id).toBeTruthy();
  const frame = await post({ op: 'frame', id: data.id, after: 0 }, 'http://localhost');
  expect(frame.headers.get('content-type')).toBe('image/jpeg');
  expect(frame.headers.get('cache-control')).toContain('no-store');
  expect((await post({ op: 'leave', id: data.id, resume: true }, 'http://localhost')).ok).toBe(true);
  expect((await post({ op: 'leave', id: data.id, resume: true }, 'http://localhost')).ok).toBe(false);
  const events = db.prepare("SELECT id FROM messages WHERE origin_intent='browser_return'").all() as { id: string }[];
  expect(events).toHaveLength(1);
  await expect.poll(() => wake.mock.calls.length).toBe(1);
  expect(turned()[0].browser).toBeUndefined();
  const resumed = start(events[0].id);
  const final = insertMessage({
    agentId: MAIN,
    role: 'assistant',
    turnNumber: resumed,
    content: 'Your statement is ready.',
  });
  finalizeTurn(MAIN, resumed, 'answered', true, final.id);
  db.prepare('UPDATE messages SET seen_at=created_at WHERE id=?').run(final.id);
  expect(turned().map((i) => i.id)).toContain(final.id);
  turn.turnNumber = start(null);
  turn.address = owner;
  expect(await run({ action: 'hand_over', reason: 'Confirm the second account.' })).toContain('press Continue in browser');
  const follow = insertMessage({
    agentId: MAIN,
    role: 'assistant',
    turnNumber: turn.turnNumber,
    content: 'Please confirm the account.',
  });
  finalizeTurn(MAIN, turn.turnNumber, 'answered', true, follow.id);
  turn.turnNumber = start(null);
  turn.address = { ...owner, kind: 'engine', isOwner: false };
  const second = await run({ action: 'navigate', url: url + '?second' });
  expect(second).toContain('Billing');
  expect(second).toContain('separate browser without the remembered sign-ins');
  expect(liveBrowser(MAIN)?.active?.page.url()).toBe(url);
  expect(liveBrowser(MAIN)?.request?.reason).toContain('Confirm');
  turn.address = owner;
  turn.turnNumber = start(null);
  insertMessage({ agentId: MAIN, role: 'user', content: "OK, I'm in" });
  expect(await run({ action: 'state' })).toContain('Billing');
  expect(liveBrowser(MAIN)?.request).toBeUndefined();
  expect(wake).toHaveBeenCalledTimes(1);
  expect(liveBrowser(MAIN)?.control.paused).toBe(false);
  expect(await run({ action: 'state' })).toContain('Billing');
  await run({ action: 'close' });
});
it('uses the existing Stop registry to interrupt a navigation without closing the session', async () => {
  const { abortInFlight, countAbortable } = await import('../../shared-state.js');
  await run({ action: 'navigate', url });
  const page = liveBrowser(MAIN)!.active!.page;
  const nav = run({ action: 'navigate', url: url + 'slow' });
  await expect.poll(() => waiting, { timeout: 10000 }).toBe(true);
  expect(abortInFlight(MAIN, 'user stop', { scope: 'all' })).toBeGreaterThan(0);
  expect(await nav).toMatch(/UNCERTAIN|[Ss]top/);
  expect(countAbortable(MAIN)).toBe(0);
  expect(liveBrowser(MAIN)?.active?.page).toBe(page);
  expect(page.isClosed()).toBe(false);
  await closeLive(MAIN);
});
it('keeps saved browser accounts out of a migration copy', async () => {
  const { copyDojoTree } = await import('../../../migration/export.js');
  const src = path.join(home, 'export-source'),
    dest = path.join(home, 'export-dest');
  mkdirSync(path.join(src, 'browser-profiles'), { recursive: true });
  writeFileSync(path.join(src, 'browser-profiles', 'test.sealed'), 'private');
  writeFileSync(path.join(src, 'control.txt'), 'public');
  copyDojoTree(src, dest);
  expect(existsSync(path.join(dest, 'control.txt'))).toBe(true);
  expect(existsSync(path.join(dest, 'browser-profiles'))).toBe(false);
});
it('enforces the helper minute and hides error details', async () => {
  const { withBrowserCall } = await import('../../browser/live.js');
  const helperCall = async () => (await withBrowserCall(HELPER, 'c', async () => ({ name: 'web_browse', toolCallId: 'c', content: 'done' }) as never)).content;
  for (let i = 0; i < 30; i++) expect(await helperCall()).toBe('done');
  expect(await helperCall()).toContain('rate limit exceeded (30 actions/minute)');
  await closeLive(HELPER);
  const fail = await withBrowserCall(MAIN, 'err', async () => {
    throw Error('not an instruction');
  });
  expect(fail.content).not.toContain('not an instruction');
});
it('marks the entire raw fallback as external', async () => {
  const { outsideSpan } = await import('../../../tools/external-content.js');
  const { extractPage } = await import('../../browser/live.js');
  const content = 'body'.repeat(2000);
  const ask = await import('../../ask-text.js');
  const stub = vi.spyOn(ask, 'askText').mockResolvedValue({ skipped: 'unavailable' });
  try {
    expect(await extractPage(MAIN, content, 'summary', url)).toContain(outsideSpan(content));
  } finally {
    stub.mockRestore();
  }
});
it('a crash explains the lost page', async () => {
  await run({ action: 'navigate', url });
  const s = liveBrowser(MAIN)!;
  const p = s.active!.page,
    c = await p.context().newCDPSession(p);
  void c.send('Page.crash').catch(() => {});
  await expect.poll(() => s.closed, { timeout: 5000 }).toBe(true);
  expect(await run({ action: 'state' })).toContain('crashed');
});
it('unavailable canvas checking still opens a good page and reports the gap', async () => {
  const view = await import('../../canvas-view.js');
  const stub = vi.spyOn(view, 'pageProblems').mockResolvedValue(['Page check unavailable.']);
  try {
    const answer = await text(MAIN, 'file_write', { path: path.join(home, 'good.html'), content: '<h1>Good</h1>' });
    expect(answer).toContain('Canvas opened.');
    expect(answer).toContain('Page check unavailable.');
  } finally {
    stub.mockRestore();
  }
});
it('fences a vision result and withholds a thrown page detail', async () => {
  await run({ action: 'navigate', url });
  const vision = await import('../../../services/vision-model.js');
  const image = await import('../../ask-picture.js');
  const m = vi.spyOn(vision, 'getEffectiveVisionModel').mockReturnValue('fixture' as never);
  const picture = vi.spyOn(image, 'askPicture').mockResolvedValue({ text: 'web words only', cutNote: '' } as never);
  try {
    const result = await run({ action: 'screenshot' });
    expect(result).toMatch(/EXTERNAL[\s\S]*web words only[\s\S]*END EXTERNAL/);
    picture.mockRejectedValueOnce(Error('private site diagnostic'));
    expect(await run({ action: 'screenshot' })).not.toContain('private site diagnostic');
  } finally {
    picture.mockRestore();
    m.mockRestore();
    await closeLive(MAIN);
  }
});
