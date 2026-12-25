// Proves that when GitHub accepts an issue but silently drops its labels, the platform
// measures the drop, tells the owner, and never lets that check cost or fake the delivery.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import os from 'node:os';
import p from 'node:path';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('no test database');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-t8-dropped-labels', 'dojo.db'),
}));

const logLines: string[] = [];
// A warn line can be made to throw on purpose: it sits outside the read-back's own try/catch.
let warnThrowsOn: string | null = null;
vi.mock('../../logger.js', () => ({
  createLogger: (component: string) => {
    const write = (level: string) => (message: string, meta?: unknown) => {
      logLines.push(`${level} ${component}: ${message} ${meta === undefined ? '' : JSON.stringify(meta)}`);
      if (level === 'warn' && warnThrowsOn !== null && message === warnThrowsOn) {
        throw new Error('the log line itself threw');
      }
    };
    return { info: write('info'), warn: write('warn'), error: write('error'), debug: write('debug') };
  },
}));

import { runMigrations } from '../../db/migrations.js';
import {
  createReport, attachDraft, submitForApproval, approveOnce, getReport, type ReportBrief,
} from '../../report/store.js';
import { saveGithubAccount, disconnectGithub, getGithubToken } from '../account.js';
import { githubStatus } from '../status.js';
import { postApprovedReport } from '../../report/post.js';
import { DOJO_REPORT_REPO_DEFAULT } from '../../report/repo.js';

// An invented literal. No real token appears in this file.
const TOKEN = 'gho_fixture-token-value-never-real';
const SIGNATURE = 'ds1-abcdef123456';
const BRIEF: ReportBrief = {
  title: 'A staged sub-agent was granted a task it had no tool group to perform',
  whatHappened: 'The tool door refused the call and the turn ended.',
  whatShouldHaveHappened: 'The capability should have been checked at assignment time.',
  whyItWentWrong: 'The grant floor omitted the category.',
  fixIdeas: 'Check the grant when the task is assigned, not when the tool is called.',
};
const TELEMETRY = {
  report: { schema: 'dojo-telemetry-1', signature: SIGNATURE, lane: 'permission' },
  platform: { version: '3.1.28', os: 'darwin', node_major: 22 },
};
// What `issueLabelsFor(reportVersion(row))` builds for the row above. Both labels.
const SENT = ['dojo-report', 'v3.1.28'];
const NOT_ACCESSIBLE = 'Resource not accessible by personal access token';
const ISSUE = 12;

// The stubbed GitHub.
interface RecordedCall { method: string; url: string; body: string; auth: string | null }
let calls: RecordedCall[] = [];
// Answers handed to successive POSTs on `/issues`, in order. The LAST one repeats.
let createAnswers: (() => Response)[] = [];
// The answer to the read-back of the created issue.
let readBack: () => Response;
const realFetch = globalThis.fetch;

const jsonRes = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const created = (n = ISSUE): Response =>
  jsonRes(201, { number: n, html_url: `https://github.com/${DOJO_REPORT_REPO_DEFAULT}/issues/${n}` });
const refused = (status: number, message: string): Response => jsonRes(status, { message });
// GitHub's Issue representation, labels as the objects the REST API really returns.
const issueWithLabels = (names: string[]): Response =>
  jsonRes(200, { number: ISSUE, labels: names.map((name, id) => ({ id, name, color: 'ededed' })) });

// Every POST to the creation endpoint, in order.
const creates = (): RecordedCall[] =>
  calls.filter(c => c.method === 'POST' && /\/repos\/.+\/issues$/.test(c.url));
// Every GET of one issue: the read-back.
const reads = (): RecordedCall[] =>
  calls.filter(c => c.method === 'GET' && /\/repos\/.+\/issues\/\d+$/.test(c.url));
const payload = (n: number): Record<string, unknown> =>
  JSON.parse(creates()[n].body) as Record<string, unknown>;

function installFetch(): void {
  globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      method, url,
      body: typeof init?.body === 'string' ? init.body : '',
      auth: headers.Authorization ?? headers.authorization ?? null,
    });
    if (url.includes('/search/issues')) return jsonRes(200, { items: [] });
    if (method === 'GET' && /\/repos\/.+\/issues\/\d+$/.test(url)) return readBack();
    const nth = creates().length - 1;
    return createAnswers[Math.min(nth, createAnswers.length - 1)]();
  }) as unknown as typeof fetch;
}

// A report sitting exactly where the Post button finds it.
function approvedReport(): string {
  const r = createReport('agent-1', 'permission', SIGNATURE);
  attachDraft(r.id, {
    lane: 'permission', signature: SIGNATURE, brief: BRIEF,
    telemetry: TELEMETRY, bundlePath: '/tmp/never-opened/bundle.json',
  });
  submitForApproval(r.id);
  approveOnce(r.id, getReport(r.id)!.updatedAt);
  return r.id;
}

// The note the owner is shown, or null. Reading it off the real outcome, never off a stub.
async function postAndNote(id: string): Promise<{ note: string | null; kind: string }> {
  const outcome = await postApprovedReport(id);
  return {
    kind: outcome.kind,
    note: outcome.kind === 'created' ? outcome.labelsDropped : null,
  };
}

beforeEach(() => {
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  calls = [];
  logLines.length = 0;
  warnThrowsOn = null;
  createAnswers = [() => created()];
  readBack = () => issueWithLabels(SENT);   // the collaborator's case is the default
  installFetch();
  disconnectGithub();
  saveGithubAccount('octocat', TOKEN, 'public_repo');
});

afterEach(() => {
  globalThis.fetch = realFetch;
  mockDb.current?.close();
  mockDb.current = null;
});

// The measured drop: GitHub 201s and keeps none of the labels.
describe('GitHub answers 201 and keeps none of the labels', () => {
  it('the report lands, and the owner is told WHICH labels did not survive', async () => {
    readBack = () => issueWithLabels([]);          // exactly what issue #4 answers
    const id = approvedReport();
    const { kind, note } = await postAndNote(id);

    // The label story must never disturb the delivery itself.
    expect(kind, JSON.stringify(logLines)).toBe('created');
    expect(getReport(id)?.status).toBe('posted');
    expect(getReport(id)?.issueNumber).toBe(ISSUE);
    expect(creates(), 'a 201 was retried').toHaveLength(1);

    // The owner being told is the point of the whole measure, so null must not come back.
    expect(note, 'GitHub kept no labels and the platform said nothing').toBeTruthy();
    for (const label of SENT) {
      expect(note, `the note does not name the dropped label ${label}`).toContain(label);
    }
    expect(note, 'the note does not say the report posted').toMatch(/posted/i);
    expect(note, 'the note does not name write access as GitHub\'s documented reason')
      .toMatch(/write access/i);
    // Without this clause, deleting the citation from both drop arms would pass the partial one.
    expect(note, 'the full drop stopped citing GitHub\'s own rule for it')
      .toContain('are silently dropped otherwise');
    expect(note, 'the note does not point triage at the trailer').toContain('dojo-sig');
  });

  it('...and the LOG carries the measurement: what was sent, what came back, what is missing', async () => {
    readBack = () => issueWithLabels([]);
    await postApprovedReport(approvedReport());
    const line = logLines.find(l => l.includes('silently dropped'));
    expect(line, `no measurement line in:\n${logLines.join('\n')}`).toBeTruthy();
    expect(line, 'the log does not record what was SENT').toContain('"sent":["dojo-report","v3.1.28"]');
    expect(line, 'the log does not record what GitHub KEPT').toContain('"kept":[]');
    expect(line, 'the log does not record the DIFFERENCE').toContain('"dropped":["dojo-report","v3.1.28"]');
    expect(line, 'the log does not name the issue the measurement is about').toContain(`"issueNumber":${ISSUE}`);
  });

  it('the read-back is ONE authenticated GET of the issue that was just created', async () => {
    readBack = () => issueWithLabels([]);
    await postApprovedReport(approvedReport());
    expect(reads(), 'the created issue was not read back exactly once').toHaveLength(1);
    expect(reads()[0].url).toBe(`https://api.github.com/repos/${DOJO_REPORT_REPO_DEFAULT}/issues/${ISSUE}`);
    expect(reads()[0].auth, 'the read-back went out without the credential').toBe(`Bearer ${TOKEN}`);
    // Order matters: it reads an issue that exists, so it cannot precede the create.
    const order = calls.filter(c => /\/repos\/.+\/issues(\/\d+)?$/.test(c.url)).map(c => c.method);
    expect(order, 'the read-back did not follow the create').toEqual(['POST', 'GET']);
  });

  it('a PARTIAL drop names only what is actually missing', async () => {
    // The property is a difference, not a boolean: the sentence must name exactly what went missing.
    readBack = () => issueWithLabels(['dojo-report']);
    const { note } = await postAndNote(approvedReport());

    const line = logLines.find(l => l.includes('silently dropped'));
    expect(line, `no measurement line in:\n${logLines.join('\n')}`).toBeTruthy();
    expect(line, 'the measurement blamed a label GitHub gave back')
      .toContain('"dropped":["v3.1.28"]');
    expect(line, 'the measurement lost the label that survived')
      .toContain('"kept":["dojo-report"]');

    expect(note, 'a surviving label was reported as dropped').toBeTruthy();
    expect(note, 'the sentence does not say WHICH label went missing')
      .toMatch(/v3\.1\.28 was dropped/);
    expect(note, 'the sentence does not say which label GitHub kept')
      .toContain('with only dojo-report');
    expect(note, 'the sentence claims `dojo-report` was dropped when GitHub kept it')
      .not.toMatch(/dojo-report,? v3\.1\.28 (?:was|were) dropped/);
  });

  it('a PARTIAL drop does not explain itself with a rule the surviving label refutes', async () => {
    // A kept label refutes GitHub's push-access rule as the cause; citing it blames a permission they have.
    readBack = () => issueWithLabels(['dojo-report']);
    const { note } = await postAndNote(approvedReport());
    expect(note, 'a surviving label was reported as dropped').toBeTruthy();
    for (const cause of ['no write access', 'are silently dropped otherwise', 'GitHub does that']) {
      expect(note, `a partial drop blamed "${cause}", which the label GitHub kept disproves`)
        .not.toContain(cause);
    }
    // Not knowing why is a thing to SAY, not a gap to leave.
    expect(note, 'the sentence neither explains the drop nor admits that nothing measured why')
      .toMatch(/will not guess/);
    expect(note, 'the owner is not told who can put the missing label back')
      .toMatch(/write access/i);

    // No capability claim either: a surviving label is no proof of who set it.
    for (const claim of ['this account can', 'shows this account', 'can label issues here']) {
      expect(note, `the partial-drop sentence infers "${claim}" from a label it did not watch `
        + 'GitHub set').not.toContain(claim);
    }
  });
});

// The control: labels that survive are not talked about.
describe('a reporter GitHub accepts labels from is told nothing', () => {
  it('both labels come back, so there is no note and no log line', async () => {
    readBack = () => issueWithLabels(SENT);
    const id = approvedReport();
    const { kind, note } = await postAndNote(id);
    expect(kind).toBe('created');
    expect(getReport(id)?.status).toBe('posted');
    expect(note, 'a delivery that kept its labels reported dropping them').toBeNull();
    for (const line of logLines) {
      expect(line, `a clean delivery logged a dropped label: ${line}`).not.toContain('silently dropped');
    }
  });

  it('...even when GitHub answers labels as bare strings instead of objects', async () => {
    // GitHub spells `labels` both ways depending on the endpoint; reading one shape would false-alarm here.
    readBack = () => jsonRes(200, { number: ISSUE, labels: SENT });
    expect((await postAndNote(approvedReport())).note).toBeNull();
  });
});

// No fabrication: a read-back that could not run claims nothing about labels.
describe('a read-back that cannot be believed says nothing about labels', () => {
  for (const [label, answer] of [
    ['the issue read 404s', () => refused(404, 'Not Found')],
    ['GitHub 500s', () => refused(500, 'Server Error')],
    ['the body will not parse', () => new Response('<html>502</html>', { status: 200 })],
    ['`labels` is absent from the answer', () => jsonRes(200, { number: ISSUE })],
    ['`labels` is not an array', () => jsonRes(200, { number: ISSUE, labels: 'dojo-report' })],
    ['the one label on the issue carries no readable name',
      () => jsonRes(200, { number: ISSUE, labels: [{ id: 1, color: 'ededed' }] })],
    ['one label reads and the other does not',
      () => jsonRes(200, { number: ISSUE, labels: [{ id: 1, name: 'dojo-report' }, { id: 2 }] })],
  ] as [string, () => Response][]) {
    it(`${label}: the report still posted, and nothing is claimed`, async () => {
      readBack = answer;
      const id = approvedReport();
      const { kind, note } = await postAndNote(id);

      // The delivery must not depend on the check: a failed read-back must not fail a posted report.
      expect(kind, `${label}: a failed read-back broke the delivery`).toBe('created');
      expect(getReport(id)?.status).toBe('posted');
      expect(getReport(id)?.issueUrl).toBeTruthy();

      // And nothing is invented: no measurement means no claim in either direction.
      expect(note, `${label}: a label drop was reported without being measured`).toBeNull();
      for (const line of logLines) {
        expect(line, `${label}: an unmeasured drop was logged as measured: ${line}`)
          .not.toContain('silently dropped');
      }
      // The unusable check is not silent either: its own line must still be recorded.
      expect(logLines.some(l => l.includes('could not read the labels back')),
        `${label}: the unusable read-back left no trace:\n${logLines.join('\n')}`).toBe(true);
    });

    it(`${label}: and the owner's connection is NOT flagged broken`, async () => {
      // The post succeeded, so the credential works: a failed read-back must not ask for reconnect.
      readBack = answer;
      await postApprovedReport(approvedReport());
      const status = githubStatus();
      expect(status.connected).toBe(true);
      expect(status.reauthRequired, `${label}: a posted report left the owner told to reconnect`)
        .toBe(false);
      expect(status.lastError, `${label}: a read-back failure was recorded as the connection's `
        + 'last outcome, although the post succeeded').toBeNull();
      expect(status.lastOkAt).toBeTruthy();
    });
  }
});

// Nothing is read back when nothing was sent.
describe('the read-back exists only where labels were actually asked for', () => {
  it('the retry arm reads nothing back — its successful request carried no labels', async () => {
    // The retry sent no labels, so a read-back would contradict its own explanation.
    createAnswers = [() => refused(403, NOT_ACCESSIBLE), () => created(ISSUE)];
    readBack = () => issueWithLabels([]);
    const { kind, note } = await postAndNote(approvedReport());
    expect(kind).toBe('created');
    expect(creates(), 'the bounded retry moved').toHaveLength(2);
    expect(reads(), 'an issue filed with no labels was read back for its labels').toHaveLength(0);
    expect(note, 'the retry stopped explaining itself').toContain('refused the labelled version');
    expect(note, 'the retry\'s sentence was overwritten by the read-back\'s')
      .not.toMatch(/write access/i);
  });

  it('`createIssue` with an empty label list reads nothing back (the direct control)', async () => {
    const { createIssue } = await import('../issues.js');
    readBack = () => issueWithLabels([]);
    const result = await createIssue(DOJO_REPORT_REPO_DEFAULT, 't', 'b', []);
    expect(result.ok).toBe(true);
    expect(reads(), 'a call that sent no labels asked GitHub which labels it kept').toHaveLength(0);
    expect(result.ok && result.labelsDropped).toBeNull();
  });

  it('a create GitHub REFUSES outright reads nothing back', async () => {
    createAnswers = [() => refused(410, 'Issues are disabled for this repository.')];
    readBack = () => issueWithLabels([]);
    const id = approvedReport();
    const outcome = await postApprovedReport(id);
    expect(outcome.kind).toBe('failed');
    expect(reads(), 'an issue that was never created was read back').toHaveLength(0);
    expect(getReport(id)?.status).toBe('approved');
  });
});

// Triage does not depend on the labels: the body trailer survives the drop.
describe('an unlabelled issue is still findable, by the trailer in its body', () => {
  it('the body GitHub accepted carries the digest a search finds it by', async () => {
    readBack = () => issueWithLabels([]);
    const id = approvedReport();
    await postApprovedReport(id);
    const body = String(payload(0).body);
    // Same digest `findIssueBySignature` searches for: dedupe and triage read one key.
    expect(body).toContain(`dojo-sig: ${SIGNATURE}`);
    expect(body).toContain('dojo-report-id: ');
    expect(String(payload(0).title)).toContain('[dojo-report]');
    expect(getReport(id)?.signature, 'the row and the published trailer disagree').toBe(SIGNATURE);
  });
});

// The credential over the new surface: the read-back path must never print it.
describe('nothing on the read-back path can print the credential', () => {
  it('no log line and no owner sentence carries the token', async () => {
    const scripts: [string, () => Response][] = [
      ['all labels dropped', () => issueWithLabels([])],
      ['labels kept', () => issueWithLabels(SENT)],
      ['read-back refused', () => refused(403, NOT_ACCESSIBLE)],
    ];
    for (const [label, answer] of scripts) {
      calls = [];
      logLines.length = 0;
      readBack = answer;
      // Non-vacuity: the token really is the sealed value, and the read-back really happened.
      expect(getGithubToken(), `${label}: the fixture token is not the sealed one`).toBe(TOKEN);
      const { note } = await postAndNote(approvedReport());
      expect(reads().length, `${label}: no read-back was performed, so nothing was swept`).toBe(1);
      for (const line of logLines) {
        expect(line, `${label}: a log line carried the token`).not.toContain(TOKEN);
      }
      expect(note ?? '', `${label}: the owner-facing sentence carried the token`).not.toContain(TOKEN);
      expect(githubStatus().lastError ?? '', `${label}: the ledger carried the token`)
        .not.toContain(TOKEN);
    }
  });
});

// The read-back must never cost the platform the delivery it already made.
describe('the label read-back cannot cost the platform the delivery it already made', () => {
  it('F5: the row is already `posted` at the moment the read-back goes out', async () => {
    const id = approvedReport();
    // The probe reads the row inside the read-back answer, as a crash in that window would find it.
    let statusWhenRead: string | undefined;
    let issueNumberWhenRead: number | null | undefined;
    readBack = () => {
      statusWhenRead = getReport(id)?.status;
      issueNumberWhenRead = getReport(id)?.issueNumber ?? null;
      return issueWithLabels([]);
    };

    const { kind, note } = await postAndNote(id);

    // Non-vacuity first: without a read-back that really went out, the ordering claim is empty.
    expect(reads().length, 'no read-back went out, so there was no window to order').toBe(1);
    expect(statusWhenRead, 'the probe never ran inside the read-back').toBeDefined();

    // The property: a crash at this instant strands nothing, the row already names the issue.
    expect(statusWhenRead, 'the read-back ran while the row was still unposted — a crash in that '
      + 'window strands a filed issue against an `approved` row, undecidable forever').toBe('posted');
    expect(issueNumberWhenRead, 'the row did not yet carry the issue number when the read-back '
      + 'went out').toBe(ISSUE);

    // The reorder must not disable the measurement: it still reaches the owner.
    expect(kind).toBe('created');
    expect(note, 'the reordered measurement stopped reaching the owner').toBeTruthy();
    expect(getReport(id)?.status).toBe('posted');
  });

  it('F6: a read-back that THROWS leaves the report delivered and the ledger clean', async () => {
    const id = approvedReport();
    // A rejecting fetch is caught by the read-back, so drive the throw from the measurement log line.
    readBack = () => issueWithLabels([]);
    warnThrowsOn = 'github silently dropped labels off an issue it accepted';

    const { kind, note } = await postAndNote(id);

    // The delivery survives: the issue is public, so the owner gets its address either way.
    expect(kind, 'a throw in the label read-back took the delivery back — the issue is public and '
      + `the owner was told it failed. ${JSON.stringify(logLines)}`).toBe('created');
    expect(getReport(id)?.status, 'the row was left unspent against a live public issue')
      .toBe('posted');
    expect(getReport(id)?.issueNumber).toBe(ISSUE);

    // Non-vacuity: the throwing log line really was reached, else no escape was driven.
    expect(logLines.some(l => l.includes('github silently dropped labels off an issue it accepted')),
      'the throwing log line was never reached, so no escape was driven').toBe(true);
    expect(reads().length, 'no read-back went out at all').toBe(1);

    // Not measured is not a drop: no sentence is invented out of a failed measurement.
    expect(note, 'a measurement that threw was reported to the owner as a label drop').toBeNull();

    // And no ledger write: the post already proved the credential works.
    expect(githubStatus().lastError ?? null, 'a failed read-back wrote a connection failure to '
      + 'the ledger after the POST had already succeeded').toBeNull();
    expect(githubStatus().connected, 'the box was shown as disconnected').toBe(true);
  });
});
