// Only the card can post a report: the owner sees the exact text before it posts. Driven through the real routes,
// with the card's decisions from the dashboard's `lib/report-edits.ts`; the card's JSX is not rendered here.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';

vi.mock('../../../logger.js', () => {
  const noop = (): void => {};
  return {
    createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }),
    setLogBroadcast: noop, readLogEntries: () => [],
  };
});

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-t6-report-card', 'dojo.db'),
  };
});

/** Every frame the routes emit, in order. A consent decision that tells nobody is half a gate. */
const frames: Array<{ type: string; data?: unknown }> = [];
vi.mock('../../ws.js', () => ({
  broadcast: (e: { type: string; data?: unknown }) => { frames.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));

import { runMigrations } from '../../../db/migrations.js';
import { reportsRouter } from '../reports.js';
import {
  createReport, attachDraft, submitForApproval, getReport, listOpenReports, type ReportBrief,
} from '../../../report/store.js';
import { saveGithubAccount, disconnectGithub } from '../../../github/account.js';
import { githubStatus } from '../../../github/status.js';
import { DOJO_REPORT_REPO_DEFAULT } from '../../../report/repo.js';
import { briefEditsFor, briefIsPostable, duplicateQuestion, postTargetSentence, type BriefFields }
  from '../../../../../dashboard/src/lib/report-edits.js';

// ── THE STUBBED GITHUB ───────────────────────────────────────────────────────────────────
// Installed for EVERY clause in this file, not only the ones that mean to post. The approve
// route reaches the network the moment a token is present, and a suite that leaves the real
// `fetch` in place would file issues on a public tracker from a test run. The default script
// is "no duplicate, then the issue is created", so a clause that does not care about GitHub
// still gets a plausible answer rather than a socket error.
interface GithubCall { method: string; url: string; body: string }
let ghCalls: GithubCall[] = [];
let searchAnswer: () => Promise<Response> | Response = () => jsonRes(200, { items: [] });
let writeAnswer: () => Promise<Response> | Response =
  () => jsonRes(201, { number: 7, html_url: 'https://github.com/d-cornerpin/dojo/issues/7' });
/**
 * THE READ-BACK OF THE CREATED ISSUE (T8 LIVE, D-B). GitHub answers 201 to a create from an account
 * without push access and SAVES THE ISSUE UNLABELLED, so the poster asks which labels are actually
 * on it. The default here is the collaborator's case — the label survives — because that is what
 * every clause in this file that is not about labels should be arranging.
 */
let readBackAnswer: () => Response =
  () => jsonRes(200, { number: 7, labels: [{ id: 1, name: 'dojo-report' }] });

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  });
}

const realFetch = globalThis.fetch;
const ghWrites = (): GithubCall[] => ghCalls.filter(c => c.method === 'POST');

function installFetch(): void {
  globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    ghCalls.push({ method, url, body: typeof init?.body === 'string' ? init.body : '' });
    if (url.includes('/search/issues')) return await searchAnswer();
    if (method === 'GET' && /\/issues\/\d+$/.test(url)) return readBackAnswer();
    return await writeAnswer();
  }) as unknown as typeof fetch;
}

const BRIEF: ReportBrief = {
  title: 't', whatHappened: 'a', whatShouldHaveHappened: 'b',
  whyItWentWrong: 'c', fixIdeas: 'd',
};
const TELEMETRY = { report: { schema: 'dojo-telemetry-1' } };

/** An invented literal. No real token appears in this file. */
const TOKEN = 'gho_fixture-token-value-never-real';
/** The destination the consent sentence names, for the clauses that are not about the destination. */
const REPO = DOJO_REPORT_REPO_DEFAULT;

const db = (): Database.Database => mockDb.current!;

/** A report sitting exactly where the Post button finds it. */
function awaiting(signature = 'ds1-aaaaaaaaaaaa', brief: ReportBrief = BRIEF): string {
  const r = createReport('agent-1', 'tool-error', signature);
  attachDraft(r.id, { lane: r.lane, signature: r.signature, brief, telemetry: TELEMETRY, bundlePath: '/tmp/x/bundle.json' });
  submitForApproval(r.id);
  return r.id;
}

const get = async (p: string): Promise<Response> => reportsRouter.request(p);
/** A press on Post as the card makes it: what is on screen right now travels with it. */
function pressed(p: string, body: unknown): unknown {
  const id = /\/([^/]+)\/approve$/.exec(p)?.[1];
  if (id === undefined || (body !== undefined && (typeof body !== 'object' || body === null || Array.isArray(body)))) return body;
  const gh = githubStatus();
  return { seen: { updatedAt: getReport(id)?.updatedAt ?? '', account: gh.connected ? gh.login ?? '' : null }, ...body as object };
}
const post = async (p: string, body?: unknown): Promise<Response> => {
  const sent = pressed(p, body);
  return reportsRouter.request(p, sent === undefined ? { method: 'POST' } : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sent),
  });
};
const patch = async (p: string, body: unknown): Promise<Response> =>
  reportsRouter.request(p, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

interface Body { ok: boolean; data?: Record<string, unknown>; error?: string }
const bodyOf = async (res: Response): Promise<Body> => await res.json() as Body;

beforeEach(() => {
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  frames.length = 0;
  ghCalls = [];
  searchAnswer = () => jsonRes(200, { items: [] });
  writeAnswer = () => jsonRes(201, { number: 7, html_url: 'https://github.com/d-cornerpin/dojo/issues/7' });
  readBackAnswer = () => jsonRes(200, { number: 7, labels: [{ id: 1, name: 'dojo-report' }] });
  installFetch();
  disconnectGithub();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  mockDb.current?.close();
  mockDb.current = null;
  // The destination clauses set it; a leak would redirect every later clause's poster.
  delete process.env.DOJO_REPORT_REPO;
});

// ── 1. ONE DOOR ─────────────────────────────────────────────────────────────────────────

describe('nothing but the approve route may spend an approval', () => {

  it('a submitted report is not posted until a human approves', () => {
    const id = awaiting();
    expect(getReport(id)?.status).toBe('awaiting_approval');
    expect(getReport(id)?.issueUrl).toBeNull();
    expect(getReport(id)?.postedAt).toBeNull();
    expect(getReport(id)?.exportPath).toBeNull();
  });

  it('a second approve is refused — no retry, no engine event, no second issue', async () => {
    const id = awaiting();
    const first = await post(`/${id}/approve`);
    expect(first.status).toBe(200);
    expect((await bodyOf(first)).data?.status).toBe('posted');

    const second = await post(`/${id}/approve`);
    expect(second.status).toBe(409);
    const body = await bodyOf(second);
    expect(body.ok).toBe(false);
    // C4: the row EXISTS. "Already decided" is not "not found".
    expect(second.status).not.toBe(404);
    expect(String(body.error).toLowerCase()).toContain('already');
    expect(getReport(id)?.status).toBe('posted');
  });

  it('refuses approval on a report that was never submitted', async () => {
    const r = createReport('agent-1', 'other', 'ds1-cccccccccccc');
    attachDraft(r.id, { lane: r.lane, signature: r.signature, brief: BRIEF, telemetry: TELEMETRY, bundlePath: '/tmp/x/bundle.json' });
    const res = await post(`/${r.id}/approve`);
    expect(res.status).toBe(409);
    expect(getReport(r.id)?.status).toBe('drafting');
  });

  it('answers 404 — not 409 — for an id that does not exist', async () => {
    const res = await post('/00000000-0000-4000-8000-000000000000/approve');
    expect(res.status).toBe(404);
  });

  it('a delivery that could not happen spends no approval, and strands no report', async () => {
    // ── THE T7 REPLACEMENT OF T6's F1 CLAUSE — SAME PROPERTY, REAL NETWORK REFUSAL ──
    // T6 stood a 503 ahead of `approveOnce` because there was no sender, and this clause held
    // the ORDERING rather than the answer: review moved that block one statement down and rode
    // 39/39 green, which left a connected box's Post SPENDING the owner's one approval on a
    // delivery that could not happen. T7 deleted the 503 — so the clause is REPLACED, NOT
    // DELETED, because the property was never "a 503 happens". It is:
    //
    //    THE OWNER'S ONE APPROVAL IS NEVER SPENT ON A DELIVERY THAT CANNOT HAPPEN.
    //
    // Now driven the way it will actually fail in the world: GitHub is connected, the report is
    // approved, and the network refuses. `postApprovedReport` leaves the row alone by design, so
    // it is the ROUTE that must hand the decision back — otherwise the row sits in `approved`,
    // off `listOpenReports()` (C1) and refused by `approveOnce` forever, delivered to nobody.
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    searchAnswer = () => { throw new Error('connect ECONNREFUSED 140.82.121.6:443'); };
    const id = awaiting('ds1-502502502502');

    const res = await post(`/${id}/approve`);
    expect(res.status, 'an upstream refusal was reported as something other than a bad gateway')
      .toBe(502);
    expect(String((await bodyOf(res)).error).length).toBeGreaterThan(10);
    expect(ghWrites(), 'the duplicate check failed and the report was filed anyway').toEqual([]);

    const row = getReport(id)!;
    expect(row.status, 'the approval was spent on a delivery that could not happen — D4')
      .toBe('awaiting_approval');
    expect(listOpenReports().map(r => r.id),
      'the report left the card without ever being delivered').toContain(id);
    expect(row.approvedAt, 'a decision was recorded that nobody made').toBeNull();
    expect(row.postedAt).toBeNull();
    expect(row.issueUrl).toBeNull();
    expect(row.exportPath ?? null).toBeNull();

    // ...and it is still the owner's to decide the moment the network comes back. Pressing Post
    // again is a fresh human act, not a retry (P3) — and it is only possible because the row is
    // still there to press Post on.
    searchAnswer = () => jsonRes(200, { items: [] });
    const later = await post(`/${id}/approve`);
    expect(later.status, 'the report could not be decided after the refusal').toBe(200);
    expect(getReport(id)?.status).toBe('posted');
    expect(getReport(id)?.issueNumber).toBe(7);
  });

  it('a credential GitHub refuses leaves the report decidable and the card honest', async () => {
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    writeAnswer = () => jsonRes(401, { message: 'Bad credentials' });
    const id = awaiting('ds1-401401401401');

    expect((await post(`/${id}/approve`)).status).toBe(502);
    expect(getReport(id)?.status).toBe('awaiting_approval');
    expect(listOpenReports().map(r => r.id)).toContain(id);
  });

  // ── THE ROUTE-LEVEL [1,0] MATRIX (T6 §10.1a2, the reviewer's C3 caveat) ────────────────
  // T2 holds this at the STORE: two doors that both read an awaiting row produce exactly one
  // approval. T6 could only drive the approve→approve half, because `markPosted` had no route
  // until now. Both orders are driven here, at the route, with a GENUINE overlap — the second
  // request arrives while the first is still waiting on GitHub — and the measurement is the
  // same one T2 makes: the deliveries that actually happened, counted, `[1, 0]`.

  it('post-then-export: a second door arrives mid-flight and delivers nothing', async () => {
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    const id = awaiting('ds1-aaaa0000aaaa');

    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    searchAnswer = async () => { await held; return jsonRes(200, { items: [] }); };

    const posting = post(`/${id}/approve`);          // connection A: connected, in flight
    await new Promise(r => setTimeout(r, 5));

    // Mid-flight the row is APPROVED and OFF the card, so no second press can be offered...
    expect(getReport(id)?.status).toBe('approved');
    expect(listOpenReports().map(r => r.id)).not.toContain(id);

    // ...and a second connection that takes the OTHER delivery door is refused anyway. (The
    // account is put back before A resumes: this is a second tab pressing Disconnect, not a
    // box that lost its token.)
    disconnectGithub();
    const exporting = await post(`/${id}/approve`);
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    release();
    const posted = await posting;

    expect(posted.status).toBe(200);
    expect(exporting.status, 'the export door delivered a report the poster had already won')
      .toBe(409);
    const row = getReport(id)!;
    expect([row.issueUrl === null ? 0 : 1, row.exportPath === null ? 0 : 1],
      'one approval produced more or fewer than one delivery').toEqual([1, 0]);
    expect(ghWrites()).toHaveLength(1);
  });

  it('export-then-post: the file wins and the poster never reaches the network', async () => {
    const id = awaiting('ds1-bbbb0000bbbb');       // unconnected: the export door
    const exporting = await post(`/${id}/approve`);
    expect(exporting.status).toBe(200);

    saveGithubAccount('octocat', TOKEN, 'public_repo');
    ghCalls = [];
    const posting = await post(`/${id}/approve`);

    expect(posting.status).toBe(409);
    expect(ghCalls, 'a delivered report reached GitHub on a second press').toEqual([]);
    const row = getReport(id)!;
    expect([row.issueUrl === null ? 0 : 1, row.exportPath === null ? 0 : 1],
      'one approval produced more or fewer than one delivery').toEqual([0, 1]);
  });

  it('a decision broadcasts report:resolved so a second tab stops showing the card', async () => {
    const id = awaiting();
    await post(`/${id}/approve`);
    expect(frames.map(f => f.type)).toContain('report:resolved');
    expect(frames.find(f => f.type === 'report:resolved')?.data)
      .toEqual({ id, status: 'posted' });
  });
});

// ── a duplicate is a QUESTION, and the approval waits for the answer ────────────────────

describe('someone already reported this — the owner chooses, the platform does not', () => {
  const MATCH = {
    number: 42, title: 'work_open refuses a granted category', state: 'open',
    html_url: 'https://github.com/d-cornerpin/dojo/issues/42',
  };
  const withMatch = (signature: string): void => {
    searchAnswer = () => jsonRes(200, { items: [{ ...MATCH, body: `dojo-sig: ${signature}` }] });
  };

  it('offers the existing issue, posts nothing, and gives the decision back', async () => {
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    const signature = 'ds1-dddd0000dddd';
    withMatch(signature);
    const id = awaiting(signature);

    const res = await post(`/${id}/approve`);
    expect(res.status).toBe(200);
    const data = (await bodyOf(res)).data!;
    expect(data.duplicate, 'the card was given nothing to ask about').toMatchObject({ number: 42 });
    expect(data.issueUrl).toBeNull();
    expect(ghWrites(), 'a second issue was filed while the owner was being asked').toEqual([]);

    // The question can only be ASKED if the report is still on the card to ask about.
    expect(getReport(id)?.status).toBe('awaiting_approval');
    expect(getReport(id)?.approvedAt).toBeNull();
    expect(listOpenReports().map(r => r.id)).toContain(id);
  });

  it('“add to it” comments on that issue and records the delivery against it', async () => {
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    writeAnswer = () => jsonRes(201, { html_url: `${MATCH.html_url}#issuecomment-9` });
    const id = awaiting('ds1-eeee0000eeee');

    const res = await post(`/${id}/approve`, { addToExisting: 42 });
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).data?.issueNumber).toBe(42);
    expect(ghWrites()).toHaveLength(1);
    expect(ghWrites()[0].url).toContain('/issues/42/comments');
    expect(getReport(id)?.status).toBe('posted');
    expect(frames.find(f => f.type === 'report:resolved')?.data).toEqual({ id, status: 'posted' });
  });

  it('“post separately” files its own issue even with a match on the tracker', async () => {
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    const signature = 'ds1-ffff0000ffff';
    withMatch(signature);
    const id = awaiting(signature);

    const res = await post(`/${id}/approve`, { postSeparately: true });
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).data?.issueNumber).toBe(7);
    expect(ghWrites()[0].url.endsWith('/issues')).toBe(true);
  });

  it('refuses an answer it does not recognise, before anything is approved', async () => {
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    const id = awaiting('ds1-9999aaaa9999');
    for (const body of [
      { addToExisting: 'the first one' }, { addToExisting: -3 }, { postSeparately: 'yes' },
      { addToExisting: 42, postSeparately: true }, { somethingElse: true }, [1, 2],
    ]) {
      const res = await post(`/${id}/approve`, body);
      expect(res.status, `a body of ${JSON.stringify(body)} was accepted`).toBe(400);
    }
    expect(getReport(id)?.status, 'an unreadable answer spent the owner\'s approval')
      .toBe('awaiting_approval');
    expect(ghCalls, 'an unreadable answer reached the network').toEqual([]);
  });
});

// ── the labels GitHub kept, on the answer the card reads ────────────────────────────────
// THE SECOND FACT THIS DOOR CARRIES BESIDE THE DELIVERY (T8 LIVE, D-B), AND IT IS PINNED HERE FOR
// THE SAME REASON `duplicate` IS. GitHub needs push access to set labels on a new issue and needs
// nothing to OPEN one, so an ordinary user's report is answered 201 and saved UNLABELLED, silently
// — measured on the wire on 2026-09-26. `github/issues.ts` reads the labels back off the issue it
// just filed and `report/post.ts` carries the sentence; three suites next door hold that half.
//
// NONE OF THEM DRIVES THIS ROUTE. Before this clause, deleting `labelsDropped` from the JSON at
// `reports.ts:202` — or renaming the wire field on one side — left the whole server suite, `npm run
// gates` and `npm run typecheck` green (the dashboard's field is optional), while the owner pressed
// Post as a non-collaborator and was shown a clean delivery with nothing said. That is the exact
// live defect of 2026-09-26, silently restored. The measurement being right is worth nothing if it
// stops at the wire, so the route's own answer is read here.

describe('the labels GitHub did not keep reach the card on the answer it reads', () => {
  it('a 201 that kept no labels puts the server\'s measured sentence on the route\'s JSON', async () => {
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    readBackAnswer = () => jsonRes(200, { number: 7, labels: [] });   // what live issue #4 answers
    const id = awaiting('ds1-la0000000000');

    const res = await post(`/${id}/approve`);
    expect(res.status).toBe(200);
    const data = (await bodyOf(res)).data!;

    // THE DELIVERY IS A SUCCESS. Nothing failed: the issue is on the tracker and the row says so.
    expect(data.status).toBe('posted');
    expect(data.issueNumber).toBe(7);
    expect(getReport(id)?.status).toBe('posted');
    // Non-vacuity: the measurement really was taken, over the wire, on this press.
    expect(ghCalls.some(c => c.method === 'GET' && /\/issues\/7$/.test(c.url)),
      'the poster never read the labels back, so this clause measures nothing').toBe(true);

    // ...AND THE CARD IS TOLD THE ISSUE IS NOT THE ONE THE OWNER PRESSED POST FOR.
    expect(typeof data.labelsDropped, 'the route answered no sentence for the card to render')
      .toBe('string');
    expect(String(data.labelsDropped), 'the sentence does not name the label that did not survive')
      .toContain('dojo-report');
    expect(String(data.labelsDropped), 'the sentence does not say the report posted')
      .toMatch(/posted/i);
  });

  it('labels that survive put nothing on the answer, so the card stays quiet', async () => {
    // The other half, and the reason the clause above cannot be satisfied by a constant: on the
    // majority case — a collaborator, whose labels GitHub keeps — this field must be absent.
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    readBackAnswer = () => jsonRes(200, { number: 7, labels: [{ id: 1, name: 'dojo-report' }] });
    const id = awaiting('ds1-la1111111111');

    const data = (await bodyOf(await post(`/${id}/approve`))).data!;
    expect(data.status).toBe('posted');
    expect(data.labelsDropped ?? null,
      'a delivery that kept its labels told the owner they were dropped').toBeNull();
  });

  it('the comment path answers no label claim at all', async () => {
    // Adding to an existing issue sends no labels, so there is nothing to have dropped. A route
    // that answered a sentence here would be describing a request it never made.
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    writeAnswer = () => jsonRes(201, { html_url: 'https://github.com/d-cornerpin/dojo/issues/42#issuecomment-9' });
    const id = awaiting('ds1-la2222222222');

    const data = (await bodyOf(await post(`/${id}/approve`, { addToExisting: 42 }))).data!;
    expect(data.status).toBe('posted');
    expect(data.labelsDropped ?? null, 'the comment path claimed something about labels').toBeNull();
  });
});

// ── the list the card draws ─────────────────────────────────────────────────────────────

describe('the card is shown exactly the rows that still hold a decision (contract C1)', () => {
  it('lists awaiting_approval only — never a draft, never an already-decided row', async () => {
    const open = awaiting('ds1-111111111111');
    const drafting = createReport('agent-1', 'other', 'ds1-222222222222');
    attachDraft(drafting.id, { lane: drafting.lane, signature: drafting.signature, brief: BRIEF, telemetry: TELEMETRY, bundlePath: '/tmp/x/bundle.json' });
    const decided = awaiting('ds1-333333333333');
    await post(`/${decided}/approve`);

    const body = await bodyOf(await get('/'));
    const ids = (body.data as unknown as Array<{ id: string }>).map(r => r.id);
    expect(ids).toEqual([open]);
    expect(ids).not.toContain(drafting.id);
    expect(ids).not.toContain(decided);
  });
});

// ── 2. THE EDIT DOOR ────────────────────────────────────────────────────────────────────

describe('the edit door is narrow and only-what-changed (T66b)', () => {
  it('refuses fields another door owns, by name, pointing at the right door', async () => {
    const id = awaiting();
    for (const [field, value] of [
      ['status', 'posted'], ['signature', 'ds1-x'], ['telemetry', {}],
      ['issueUrl', 'https://example.invalid/1'], ['lane', 'tool-error'],
    ] as Array<[string, unknown]>) {
      const res = await patch(`/${id}`, { [field]: value });
      expect(res.status, `PATCH {${field}} was not refused`).toBe(400);
      const body = await bodyOf(res);
      expect(String(body.error), `the refusal does not name \`${field}\``).toContain(field);
    }
    // ...and the row is untouched by all five attempts.
    expect(getReport(id)?.brief).toEqual(BRIEF);
    expect(getReport(id)?.status).toBe('awaiting_approval');
  });

  it('refuses a body that names nothing, and one that names something invented', async () => {
    const id = awaiting();
    expect((await patch(`/${id}`, {})).status).toBe(400);
    expect((await patch(`/${id}`, { nonsense: 'x' })).status).toBe(400);
  });

  it('a PATCH naming only the title leaves every other field byte-identical', async () => {
    const id = awaiting('ds1-bbbbbbbbbbbb');
    const res = await patch(`/${id}`, { title: 'a better title' });
    expect(res.status).toBe(200);
    const after = getReport(id)!;
    expect(after.brief!.title).toBe('a better title');
    expect(after.brief!.whatHappened).toBe(BRIEF.whatHappened);
    expect(after.brief!.whatShouldHaveHappened).toBe(BRIEF.whatShouldHaveHappened);
    expect(after.brief!.whyItWentWrong).toBe(BRIEF.whyItWentWrong);
    expect(after.brief!.fixIdeas).toBe(BRIEF.fixIdeas);
    expect(after.telemetry).toEqual(TELEMETRY);
    expect(after.signature).toBe('ds1-bbbbbbbbbbbb');
    expect(after.status).toBe('awaiting_approval');
  });

  it('the form sends only what moved, and what it sends is what the door accepts', async () => {
    const original: BriefFields = { ...BRIEF };
    const edited: BriefFields = { ...BRIEF, title: 'a better title' };
    const edits = briefEditsFor(original, edited);
    // The form's rule: a key is PRESENT only when that field actually moved.
    expect(Object.keys(edits)).toEqual(['title']);

    const id = awaiting();
    const res = await patch(`/${id}`, edits);
    expect(res.status, 'the door refused the exact body the form builds').toBe(200);
    const after = getReport(id)!;
    expect(after.brief!.title).toBe('a better title');
    expect(after.brief!.fixIdeas).toBe(BRIEF.fixIdeas);
  });

  it('an unchanged form sends nothing at all, and the door refuses an empty patch', async () => {
    expect(briefEditsFor({ ...BRIEF }, { ...BRIEF })).toEqual({});
    const id = awaiting();
    expect((await patch(`/${id}`, briefEditsFor({ ...BRIEF }, { ...BRIEF }))).status).toBe(400);
  });

  it('refuses any edit once the row is approved or posted — the approver saw the text', async () => {
    const id = awaiting();
    await post(`/${id}/approve`);
    const res = await patch(`/${id}`, { title: 'sneak' });
    expect(res.status).toBe(409);
    expect(String((await bodyOf(res)).error).toLowerCase()).toContain('frozen');
    expect(getReport(id)!.brief!.title).toBe(BRIEF.title);
  });

  it('refuses an edit on a report nobody has been asked about yet', async () => {
    const r = createReport('agent-1', 'other', 'ds1-dddddddddddd');
    attachDraft(r.id, { lane: r.lane, signature: r.signature, brief: BRIEF, telemetry: TELEMETRY, bundlePath: '/tmp/x/bundle.json' });
    expect((await patch(`/${r.id}`, { title: 'x' })).status).toBe(409);
    expect(getReport(r.id)!.brief!.title).toBe(BRIEF.title);
  });

  it('answers a plain sentence when the edit door THROWS, not only when it returns null (C8)', async () => {
    const id = awaiting();
    // `editBrief` is the one door with a transaction: under concurrent writers SQLite raises
    // SQLITE_BUSY_SNAPSHOT rather than answering. A trigger that ABORTs the UPDATE reproduces
    // the shape through the REAL code path — the SELECTs still work, so the route gets past its
    // existence check and into the door, which is exactly where the throw happens in production.
    db().prepare(
      `CREATE TRIGGER t6_busy BEFORE UPDATE ON dojo_reports
       BEGIN SELECT RAISE(ABORT, 'SQLITE_BUSY_SNAPSHOT: database is locked'); END`,
    ).run();
    const res = await patch(`/${id}`, { title: 'x' });
    db().prepare('DROP TRIGGER t6_busy').run();
    expect(res.status, 'a throw from editBrief reached the client as a crash').toBe(500);
    const body = await bodyOf(res);
    expect(body.ok).toBe(false);
    expect(String(body.error).length, 'the client was told nothing').toBeGreaterThan(10);
    expect(getReport(id)!.brief!.title).toBe(BRIEF.title);
  });
});

// ── 3. CANCEL IS TERMINAL ───────────────────────────────────────────────────────────────

describe('cancel is the safe direction, and it is terminal', () => {
  it('cancels, says so, and tells the other tabs', async () => {
    const id = awaiting();
    const res = await post(`/${id}/cancel`);
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).data).toEqual({ status: 'cancelled' });
    expect(frames.find(f => f.type === 'report:resolved')?.data)
      .toEqual({ id, status: 'cancelled' });
  });

  it('a cancelled report cannot be approved, edited, or cancelled twice', async () => {
    const id = awaiting();
    await post(`/${id}/cancel`);
    expect((await post(`/${id}/approve`)).status).toBe(409);
    expect((await patch(`/${id}`, { title: 'x' })).status).toBe(409);
    expect((await post(`/${id}/cancel`)).status).toBe(409);
    expect(getReport(id)?.status).toBe('cancelled');
    expect(getReport(id)?.exportPath).toBeNull();
  });

  it('a status this release does not recognise is terminal, never repaired (contract C5)', async () => {
    const id = awaiting();
    db().prepare("UPDATE dojo_reports SET status = 'from_the_future' WHERE id = ?").run(id);
    expect(getReport(id)?.status).toBe('cancelled');
    expect((await post(`/${id}/approve`)).status).toBe(409);
    expect((await patch(`/${id}`, { title: 'x' })).status).toBe(409);
    // ...and the route did not "fix" the column on its way past.
    expect((db().prepare('SELECT status FROM dojo_reports WHERE id = ?').get(id) as { status: string }).status)
      .toBe('from_the_future');
  });
});

// ── the text the owner approved is the text that leaves ─────────────────────────────────

describe('what the card shows is what leaves, byte for byte', () => {
  // Characters a renderer is most likely to "help" with: markdown emphasis, a heading, a fence,
  // HTML, and a trailing space. D4 says the user sees the EXACT text; a card or an exporter that
  // mangles any of these shows one thing and publishes another.
  const HOSTILE: ReportBrief = {
    title: '*work_open* refused #14 — <b>the grant floor</b>',
    whatHappened: 'The tool answered:\n```\nnot granted\n```\nand the turn ended.  ',
    whatShouldHaveHappened: '# It should have opened a task\n\n- one\n- two',
    whyItWentWrong: 'The floor omitted `Work Tracker`, and _nothing_ re-checked it.',
    fixIdeas: 'Add the label. <script>alert(1)</script> 100% of the time.',
  };

  // ⚠ WHERE THE TITLE GOES CHANGED IN T7, AND THE CLAUSE HAD TO LEARN IT RATHER THAN DROP IT.
  // One renderer now serves both doors, and its output is an ISSUE BODY — which carries no
  // title, because an issue carries its title in its own field. So the title is checked where
  // it actually rides now: the prefilled link on the export path, and the POSTed `title` on the
  // GitHub path. Four fields in the body plus one in the title is still all five; a clause that
  // quietly stopped checking the title would be the same claim with a hole in it.

  it('the bytes the card is served are the bytes that reach the exported file', async () => {
    const id = awaiting('ds1-eeeeeeeeeeee', HOSTILE);
    const served = getReport(id)?.brief as ReportBrief;
    for (const key of Object.keys(HOSTILE) as Array<keyof ReportBrief>) {
      expect(served[key], `the route transformed \`${key}\` on the way to the card`)
        .toBe(HOSTILE[key]);
    }

    const res = await post(`/${id}/approve`);
    expect(res.status).toBe(200);
    const data = (await bodyOf(res)).data!;
    const written = fs.readFileSync(String(data.exportPath), 'utf8');
    for (const key of Object.keys(HOSTILE) as Array<keyof ReportBrief>) {
      if (key === 'title') continue;
      expect(written, `\`${key}\` was mangled between the card and the file`)
        .toContain(HOSTILE[key]);
    }
    // ...and the title reaches the issue form, verbatim, inside the prefilled link.
    const prefilled = new URL(String(data.newIssueUrl)).searchParams;
    expect(String(prefilled.get('title')), 'the owner\'s title never reached the issue form')
      .toContain(HOSTILE.title);
    expect(prefilled.get('body'), 'the link carries a different body from the file')
      .toBe(written);
  });

  it('an edited brief posts the EDITED text exactly', async () => {
    // A distinctive original, so "the old text is gone" is a real claim: the shared fixture's
    // one-letter fields appear inside almost any English sentence.
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    const ORIGINAL = { ...BRIEF, title: 'THE-TITLE-THE-AGENT-WROTE', fixIdeas: 'THE-FIX-THE-AGENT-WROTE' };
    const id = awaiting('ds1-ffffffffffff', ORIGINAL);
    const EDITED = 'a title the owner wrote, with *stars* and a #hash';
    const EDITED_FIX = 'the fix the OWNER wrote instead';
    expect((await patch(`/${id}`, { title: EDITED, fixIdeas: EDITED_FIX })).status).toBe(200);

    // The card re-reads before the owner presses Post: saving is never approving.
    const reread = getReport(id)?.brief as ReportBrief;
    expect(reread.title).toBe(EDITED);

    expect((await post(`/${id}/approve`)).status).toBe(200);
    const sent = JSON.parse(ghWrites()[0].body) as { title: string; body: string };
    expect(sent.title).toContain(EDITED);
    expect(sent.title, 'the title the owner replaced was published anyway')
      .not.toContain(ORIGINAL.title);
    expect(sent.body).toContain(EDITED_FIX);
    expect(sent.body, 'the text the owner replaced was published anyway')
      .not.toContain(ORIGINAL.fixIdeas);
  });
});

// ── the delivery the card promises is the delivery the route performs ───────────────────

describe('the card\'s sentence and the route\'s branch answer the same question', () => {
  it('an unconnected box promises a file, and gets a file', async () => {
    const id = awaiting();
    expect(postTargetSentence({ connected: false, login: null, loginInProgress: false, repo: REPO }))
      .toContain('Nothing is sent');
    const res = await post(`/${id}/approve`);
    const data = (await bodyOf(res)).data!;
    expect(data.issueUrl).toBeNull();
    expect(String(data.exportPath)).toContain('report.md');
  });

  it('a connected box promises a PUBLIC issue under the owner\'s own name', () => {
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    const sentence = postTargetSentence({ connected: true, login: 'octocat', loginInProgress: false, repo: REPO });
    expect(sentence).toContain('public');
    expect(sentence, 'the card must name WHICH GitHub identity posts').toContain('octocat');
  });

  it('...and a sign-in open ON TOP of a live connection still promises the issue', () => {
    // ⚠ THE ONE CASE WHERE `githubCardState` IS THE WRONG PREDICATE, AND WHY THIS CLAUSE EXISTS.
    // T5's card answers "which of four cards to draw", and there `connecting` OUTRANKS
    // `connected` — correct for that question. The question here is different: "will pressing
    // Post publish, or write a file?" The route answers it from the TOKEN (`githubStatus()
    // .connected`), so a card that re-derived the promise from `githubCardState` would say
    // "saved as a file on this Mac, nothing is sent" at the exact moment the route publishes a
    // public issue. That is a consent gate telling the truth's opposite, which is D4 inverted.
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    const sentence = postTargetSentence({ connected: true, login: 'octocat', loginInProgress: true, repo: REPO });
    expect(sentence).toContain('public');
    expect(sentence).not.toContain('Nothing is sent');
  });

  it('a connection with no name says so instead of printing null', () => {
    const sentence = postTargetSentence({ connected: true, login: null, loginInProgress: false, repo: REPO });
    expect(sentence).toContain('public');
    expect(sentence).not.toContain('null');
  });
});

// ── THE SENTENCE NAMES THE DESTINATION, AND THE DESTINATION IS THE SERVER'S (T8 finding 5) ──
//
// The live T8 card read *"This will be posted as a public issue on the Dojo's issue tracker, as
// the-owner"* while `DOJO_REPORT_REPO` pointed at `d-cornerpin/dojo-report-live-test`. The
// destination the owner was shown and the destination the poster used were different pages, in
// the one sentence whose whole job is to say where their words go. Two halves to the fix and both
// are here: the sentence NAMES the repository, and the repository it names is the one the SERVER
// resolved — `reportRepo()`, the same function `post.ts` and `export.ts` call.

describe('the card is told WHERE the report goes, by the door that decides it', () => {
  it('names the repository in both branches — the issue one and the paste-a-file one', () => {
    const connected = postTargetSentence({
      connected: true, login: 'octocat', loginInProgress: false, repo: 'd-cornerpin/dojo-scratch',
    });
    expect(connected, 'the connected sentence does not say which repository receives the issue')
      .toContain('d-cornerpin/dojo-scratch');
    // The unconnected branch writes a file whose prefilled link opens `/<repo>/issues/new`, so
    // it has a destination too and the card may not be vaguer about it.
    const unconnected = postTargetSentence({
      connected: false, login: null, loginInProgress: false, repo: 'd-cornerpin/dojo-scratch',
    });
    expect(unconnected).toContain('d-cornerpin/dojo-scratch');
    expect(unconnected).toContain('Nothing is sent');
  });

  it('serves the OVERRIDDEN repository, not the default, beside the rows the card draws', async () => {
    process.env.DOJO_REPORT_REPO = 'd-cornerpin/dojo-report-live-test';
    awaiting();
    const body = await bodyOf(await get('/'));
    expect(body.ok).toBe(true);
    expect((body as unknown as { destinationRepo?: string }).destinationRepo,
      'the list door did not tell the card where the report goes')
      .toBe('d-cornerpin/dojo-report-live-test');
    // …and the sentence built from that answer names the scratch repository rather than the
    // Dojo's own tracker. This is the live T8 defect, end to end.
    const sentence = postTargetSentence({
      connected: true, login: 'the-owner', loginInProgress: false,
      repo: (body as unknown as { destinationRepo?: string }).destinationRepo ?? '',
    });
    expect(sentence).toContain('d-cornerpin/dojo-report-live-test');
    // ⚠ NOT `not.toContain(DOJO_REPORT_REPO_DEFAULT)` — the override literally begins with the
    // default's own slug, so that assertion can never pass on this fixture and would have to be
    // weakened to nothing. The claim that actually matters is that the OLD, unqualified phrase
    // is gone: that phrase is what the owner read while his report went somewhere else.
    expect(sentence, 'the card still describes the destination as the Dojo\'s own tracker while '
      + 'the poster files on a scratch repository').not.toContain('the Dojo\'s issue tracker');
  });

  it('falls back to the generic phrase rather than GUESSING a repository', () => {
    // An empty slug means the list door has not answered yet. Substituting the default here
    // would be the card inventing a destination — the same class of wrong as the sentence this
    // fix replaces, one step further from the evidence.
    const sentence = postTargetSentence({
      connected: true, login: 'octocat', loginInProgress: false, repo: '',
    });
    expect(sentence).toContain('the Dojo\'s issue tracker');
    expect(sentence).not.toContain(DOJO_REPORT_REPO_DEFAULT);
    expect(sentence, 'an empty destination rendered as an empty phrase').not.toContain('repository ,');
  });

  it('the default box says the default repository, so the clause above is not the only path', async () => {
    delete process.env.DOJO_REPORT_REPO;
    awaiting();
    const body = await bodyOf(await get('/'));
    expect((body as unknown as { destinationRepo?: string }).destinationRepo)
      .toBe(DOJO_REPORT_REPO_DEFAULT);
  });
});

// ── the router's own inventory ──────────────────────────────────────────────────────────

describe('the route list and the frame list check themselves', () => {
  const ROUTE_PATHS: ReadonlyArray<readonly [string, string]> = [
    ['GET', '/'], ['PATCH', '/:id'],
    ['POST', '/:id/approve'], ['POST', '/:id/cancel'],
  ];

  it('the router exposes exactly the declared routes — it cannot go stale', () => {
    // T4's fix-round-3 lesson, inherited verbatim: filter middleware by METHOD AND PATH. A real
    // `.all('/x', h)` handler is recorded as `ALL /x` and discarding it by method alone is how a
    // route hides at full green.
    const middleware = reportsRouter.routes.filter(r => r.method === 'ALL' && r.path === '/*');
    expect(middleware, 'this router grew middleware — re-check that the filter below still only '
      + 'removes middleware, and that no `.all()` handler hides behind it').toEqual([]);
    const real = [...new Set(
      reportsRouter.routes
        .filter(r => !(r.method === 'ALL' && r.path === '/*'))
        .map(r => `${r.method} ${r.path}`),
    )].sort();
    expect(real.length, 'the router exposes no routes — this clause would pass over nothing')
      .toBeGreaterThan(0);
    expect(
      real,
      'a route exists that this file does not drive. Add it to ROUTE_PATHS — and if it can '
      + 'reach the approval, say why it is safe.',
    ).toEqual(ROUTE_PATHS.map(([m, p]) => `${m} ${p}`).sort());
  });

  it('no /api/reports answer carries the GitHub token', async () => {
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    const id = awaiting();
    for (const [method, p] of ROUTE_PATHS) {
      const res = await reportsRouter.request(p.replace(':id', id), { method });
      const text = await res.text();
      expect(text.length, `${method} ${p} answered with an empty body`).toBeGreaterThan(0);
      expect(text, `${method} ${p} put the token in its response body`).not.toContain(TOKEN);
    }
  });
});

// ── the card holds no copy of a rule the lib is guarding ────────────────────────────────

describe('the card renders, and decides nothing on its own', () => {

  it('the question names the issue it is asking about, and offers both answers', () => {
    const asked = duplicateQuestion({
      number: 42, url: 'https://github.com/d-cornerpin/dojo/issues/42',
      title: 'work_open refuses a granted category',
    });
    expect(asked, 'the owner is asked to agree to an issue they cannot identify').toContain('42');
    expect(asked).toContain('work_open refuses a granted category');
    expect(asked.toLowerCase()).toContain('add your details');
    expect(asked.toLowerCase(), 'the second answer was not offered').toContain('separate');
  });

  it('a match with no title is still identified, and never prints an empty quotation', () => {
    const asked = duplicateQuestion({ number: 7, url: 'https://example.invalid/7', title: '   ' });
    expect(asked).toContain('#7');
    expect(asked).not.toContain('“”');
    expect(asked).not.toContain('undefined');
  });
});

// ── the form's own rules ────────────────────────────────────────────────────────────────

describe('the form refuses to ask for consent to nothing', () => {
  it('a brief with an empty field is not postable, and the reason names the field', () => {
    const verdict = briefIsPostable({ ...BRIEF, whatHappened: '   ' });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain('whatHappened');
  });

  it('a whole brief is postable', () => {
    expect(briefIsPostable({ ...BRIEF }).ok).toBe(true);
  });

  it('every moved field is reported, and only the moved ones', () => {
    const edits = briefEditsFor(
      { ...BRIEF },
      { ...BRIEF, whatHappened: 'changed', fixIdeas: 'also changed' },
    );
    expect(Object.keys(edits).sort()).toEqual(['fixIdeas', 'whatHappened']);
    expect(edits.whatHappened).toBe('changed');
  });
});

// ── an approval is for what was shown ───────────────────────────────────────────────────

describe('a press on Post approves only what the card was showing', () => {
  const approve = (id: string, seen: unknown): Promise<Response> => Promise.resolve(reportsRouter.request(`/${id}/approve`, {
    method: 'POST', body: JSON.stringify({ seen }),
  }));
  const refused = async (res: Response, id: string): Promise<void> => {
    expect(res.status).toBe(409);
    expect((await bodyOf(res)).error).toContain('changed since you read it');
    expect(getReport(id)?.status).toBe('awaiting_approval');
    expect(ghWrites()).toEqual([]);
  };

  it('text edited since it was shown is not posted', async () => {
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    const id = awaiting();
    const seen = { updatedAt: getReport(id)!.updatedAt, account: 'octocat' };
    await patch(`/${id}`, { title: 'words from another window' });
    await refused(await approve(id, seen), id);
  });

  it('a card that promised a file posts nothing once GitHub is connected', async () => {
    const id = awaiting();
    const seen = { updatedAt: getReport(id)!.updatedAt, account: null };
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    await refused(await approve(id, seen), id);
  });

  it('an account signed in during the duplicate search files nothing', async () => {
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    const id = awaiting();
    searchAnswer = () => { saveGithubAccount('someone-else', TOKEN, 'public_repo'); return jsonRes(200, { items: [] }); };
    const res = await approve(id, { updatedAt: getReport(id)!.updatedAt, account: 'octocat' });
    expect(res.status).toBe(502);
    expect(ghWrites()).toEqual([]);
  });

  it('a report being posted cannot be discarded, and says why', async () => {
    saveGithubAccount('octocat', TOKEN, 'public_repo');
    const id = awaiting();
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    searchAnswer = async () => { await held; return jsonRes(200, { items: [] }); };
    const posting = post(`/${id}/approve`);
    await new Promise(r => setTimeout(r, 5));
    const discard = await post(`/${id}/cancel`);
    expect(discard.status).toBe(409);
    expect((await bodyOf(discard)).error).toContain('being posted');
    release();
    await posting;
    expect(getReport(id)?.issueNumber).toBe(7);
  });

  it('a newer report waits its turn behind the one on the card', async () => {
    const first = awaiting('ds1-111111111111');
    const second = awaiting('ds1-222222222222');
    expect(listOpenReports().map(r => r.id)).toEqual([first, second]);
  });
});
