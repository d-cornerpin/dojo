// Proves the report-state lane tells the engine what became of a report card right now,
// so an earlier reply about the card is never repeated as the current state.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-report-state-lane-test', 'dojo.db'),
  };
});

import { runMigrations } from '../../db/migrations.js';
import { REPORT_STATE_LIVE_CAP, REPORT_STATE_MAX_ROWS, REPORT_STATE_WINDOW_DAYS, buildReportStateInjection, recentReportRows, renderReportStateBlock } from '../state-lane.js';
import { POST_BUDGET_ENTRY_LANE, isProtectedLaneId } from '../../memory/lanes.js';
import { cancelReport, createReport, submitForApproval, attachDraft } from '../store.js';
import { draftHead, gatherHead, submitHead } from '../../agent/tools/cat/report-prose.js';

const AGENT = 'card-owner';
const OTHER = 'card-owner-two';
const db = (): Database.Database => mockDb.current!;

// A report row in an exact state at an exact recorded instant.
function seedReport(p: {
  id: string; status: string; updatedAt: string; agentId?: string;
  issueUrl?: string; exportPath?: string;
}): string {
  db().prepare(
    `INSERT INTO dojo_reports (id, agent_id, status, lane, signature, created_at, updated_at,
                               issue_url, export_path)
     VALUES (?, ?, ?, 'other', ?, ?, ?, ?, ?)`,
  ).run(p.id, p.agentId ?? AGENT, p.status, `sig-${p.id}`, p.updatedAt, p.updatedAt,
    p.issueUrl ?? null, p.exportPath ?? null);
  return p.id;
}
const daysAgo = (n: number): string =>
  new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 19).replace('T', ' ');

// Seeded on SQLite's own clock: the settled filter reads datetime('now'), which JS fake timers cannot move.
function seedReportAtDbTime(id: string, status: string, ...modifiers: string[]): string {
  const mods = modifiers.map(() => ', ?').join('');
  db().prepare(
    `INSERT INTO dojo_reports (id, agent_id, status, lane, signature, created_at, updated_at)
     VALUES (?, ?, ?, 'other', ?, datetime('now'${mods}), datetime('now'${mods}))`,
  ).run(id, AGENT, status, `sig-${id}`, ...modifiers, ...modifiers);
  return id;
}

const block = (agentId = AGENT): string => buildReportStateInjection(agentId) ?? '';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  for (const id of [AGENT, OTHER]) {
    db().prepare(
      `INSERT INTO agents (id, name, status, session_started_at) VALUES (?, ?, 'idle', '1970-01-01')`,
    ).run(id, id);
  }
});

// Each shape gets the one contradiction its earlier reply needed.

describe('§1 the three round-4 shapes get the contradiction their reply needed', () => {
  const ID = '0f6f237c-6b28-4089-acff-8187eb00cef7';

  it('shape 0 — file, cancel, re-ask: the lane names the id and says NOTHING is on the dashboard', () => {
    seedReport({ id: ID, status: 'cancelled', updatedAt: daysAgo(0) });
    const b = block();
    // Match the row's own state word, not the legend's: a row with a wrong word must still fail.
    expect(b).toContain(`${ID}: WITHDRAWN `);
    expect(b).not.toContain(': PREVIEW CARD UP');
    expect(b).toContain('the user can see NOTHING');
    expect(b).toContain('nothing reached the Dojo builders');
    expect(b).toMatch(/file a FRESH report/i);
    expect(b).toContain('including your own');
    for (const phrase of ['sitting on your dashboard', 'preview card', 'waiting for you to press Post']) {
      expect(b, 'the negative instruction must name the failure\'s own vocabulary').toContain(phrase);
    }
    expect(b).toContain('history and no longer applies');
  });

  it('shape 1 — the card STILL standing renders the opposite, and never implies it was sent', () => {
    const live = seedReport({ id: 'fc25b9fe-7b15-40ae-a7c4-8628d59ab50f', status: 'awaiting_approval', updatedAt: daysAgo(0) });
    const b = block();
    expect(b).toContain(live);
    expect(b).toContain('PREVIEW CARD UP');
    expect(b).toContain('the decision is theirs');
    expect(b).toContain('Nothing has been sent yet');
    expect(b).toContain('cannot press Post for them');
    expect(b, 'a standing card must not be described as withdrawn').not.toContain(': WITHDRAWN');
  });

  it('shape 2 — the deeper re-ask: the lane is the same record however many times they ask', () => {
    seedReport({ id: '6d6ecfeb-8faf-4524-9d84-7f73aff09e90', status: 'cancelled', updatedAt: daysAgo(0) });
    const first = block();
    const third = block();
    expect(third).toBe(first);
    expect(third).toContain('WITHDRAWN');
  });

  it('END TO END THROUGH THE REAL DOORS: submit then cancel, and the lane follows the row', () => {
    const row = createReport(AGENT, 'wrong-answer', 'sig-live');
    attachDraft(row.id, {
      lane: 'wrong-answer',
      signature: 'sig-live',
      brief: { title: 't', whatHappened: 'w', whatShouldHaveHappened: 's', whyItWentWrong: 'y', fixIdeas: 'f' },
      telemetry: {},
      bundlePath: '/tmp/b.json',
    });
    expect(submitForApproval(row.id)?.status).toBe('awaiting_approval');
    expect(block()).toContain('PREVIEW CARD UP');
    expect(cancelReport(row.id)?.status).toBe('cancelled');
    const after = block();
    expect(after).toContain(`${row.id}: WITHDRAWN `);
    expect(after).not.toContain(`${row.id}: PREVIEW CARD UP`);
  });

  it('another agent\'s report is never in this agent\'s lane', () => {
    seedReport({ id: 'theirs-0000-0000-0000-000000000001', status: 'awaiting_approval', updatedAt: daysAgo(0), agentId: OTHER });
    expect(buildReportStateInjection(AGENT)).toBeNull();
    expect(buildReportStateInjection(OTHER)).toContain('PREVIEW CARD UP');
  });
});

// One row per status: the word it renders, the phrases it must carry, and the words it must not.

const TABLE: Array<{ status: string; word: string; must: string[]; mustNot: string[] }> = [
  { status: 'cancelled', word: 'WITHDRAWN',
    must: ['the user can see NOTHING', 'file a FRESH report', 'cannot be revived'],
    mustNot: ['PREVIEW CARD UP', 'FILED'] },
  { status: 'awaiting_approval', word: 'PREVIEW CARD UP',
    must: ['decision is theirs', 'Nothing has been sent yet'], mustNot: ['WITHDRAWN'] },
  { status: 'drafting', word: 'UNFINISHED',
    must: ['the user can see NOTHING yet', 'phase="submit"', 'CAN still be finished'],
    mustNot: ['PREVIEW CARD UP', 'WITHDRAWN'] },
  { status: 'approved', word: 'APPROVED, SENDING',
    must: ['do not promise a link'], mustNot: ['WITHDRAWN'] },
  { status: 'posted', word: 'FILED',
    must: ['reached the builders'], mustNot: ['WITHDRAWN', 'PREVIEW CARD UP'] },
  { status: 'exported-by-a-future-writer', word: 'UNRECOGNISED STATE',
    must: ['NOT on their dashboard'], mustNot: ['FILED', 'PREVIEW CARD UP'] },
];

describe('§2 every state renders the truth that decides what the user can see', () => {
  for (const row of TABLE) {
    it(`${row.status} → ${row.word}`, () => {
      const id = `r-${row.status}-0000-0000-000000000001`;
      seedReport({
        id, status: row.status, updatedAt: daysAgo(0),
        issueUrl: row.status === 'posted' ? 'https://example.invalid/issues/7' : undefined,
      });
      const b = block();
      expect(b).toContain(row.word);
      for (const m of row.must) expect(b.toLowerCase()).toContain(m.toLowerCase());
      // The row itself never carries another state's word; the id keeps the legend out of the check.
      for (const n of row.mustNot) expect(b).not.toContain(`${id}: ${n}`);
    });
  }

  it('a posted row carries its issue URL, and a posted row without one says so instead of inventing it', () => {
    seedReport({ id: 'p-1', status: 'posted', updatedAt: daysAgo(0), issueUrl: 'https://example.invalid/issues/9' });
    expect(block()).toContain('https://example.invalid/issues/9');
    db().prepare('DELETE FROM dojo_reports').run();
    seedReport({ id: 'p-2', status: 'posted', updatedAt: daysAgo(0) });
    expect(block()).toContain('no link recorded');
  });

  it('the legend covers only the states PRESENT — bytes the turn does not need are not spent', () => {
    seedReport({ id: 'only-cancelled', status: 'cancelled', updatedAt: daysAgo(0) });
    const b = block();
    expect(b).toContain('WITHDRAWN means the user can see NOTHING');
    expect(b, 'no card is up, so its legend line has no business being here').not.toContain('PREVIEW CARD UP means');
    expect(b).not.toContain('FILED means');
  });
});

// A standing card is never elided and never aged out, or the block's completeness claim is a lie.

describe('§2b a live card cannot be elided, aged out, or called history', () => {
  it('SHAPE A — five cancels today + one standing card: the cap must not squeeze the card out', () => {
    for (let i = 0; i < REPORT_STATE_MAX_ROWS; i++) {
      seedReport({ id: `fresh-cancel-${i}`, status: 'cancelled', updatedAt: daysAgo(0.001 * i) });
    }
    const card = seedReport({ id: 'the-live-card', status: 'awaiting_approval', updatedAt: daysAgo(3) });
    const b = block();
    expect(b, 'the card the user is looking at RIGHT NOW was elided by the row cap').toContain(card);
    expect(b).toContain(`${card}: PREVIEW CARD UP`);
    // A live card outranks settled rows, so it must render before them.
    expect(b.indexOf(card)).toBeLessThan(b.indexOf('fresh-cancel-0'));
    expect(b).toContain('Every report of yours that is still LIVE is listed above');
  });

  it('SHAPE B — a NINE-DAY-OLD standing card still renders (non-terminal rows never age out)', () => {
    const old = seedReport({ id: 'nine-days-old-card', status: 'awaiting_approval', updatedAt: daysAgo(9) });
    seedReport({ id: 'fresh-cancel', status: 'cancelled', updatedAt: daysAgo(0) });
    const read = recentReportRows(AGENT);
    expect(read.live.map((r) => r.id)).toEqual([old]);
    const b = block();
    expect(b, 'an aged-out standing card is the F1 defect: the block would call a true claim history')
      .toContain(`${old}: PREVIEW CARD UP`);
    expect(b).toContain('however old it is');
  });

  it('the other two non-terminal states age out no more than the card does', () => {
    seedReport({ id: 'old-draft', status: 'drafting', updatedAt: daysAgo(30) });
    seedReport({ id: 'old-approved', status: 'approved', updatedAt: daysAgo(400) });
    const read = recentReportRows(AGENT);
    expect(read.live.map((r) => r.id).sort()).toEqual(['old-approved', 'old-draft']);
    expect(block()).toContain('UNFINISHED');
    expect(block()).toContain('APPROVED, SENDING');
  });

  it('CONTROL — a TERMINAL row DOES age out, which is what keeps the block small', () => {
    // Terminal rows age out safely: the cancel door stamps updated_at at the instant of withdrawal.
    seedReport({ id: 'old-cancel', status: 'cancelled', updatedAt: daysAgo(8) });
    seedReport({ id: 'old-posted', status: 'posted', updatedAt: daysAgo(8) });
    expect(recentReportRows(AGENT).settled).toHaveLength(0);
    expect(buildReportStateInjection(AGENT)).toBeNull();
  });

  it('the cancel door itself keeps the horizon honest: cancelling REFRESHES updated_at', () => {
    const row = createReport(AGENT, 'wrong-answer', 'sig-h');
    db().prepare("UPDATE dojo_reports SET created_at = ?, updated_at = ? WHERE id = ?")
      .run(daysAgo(20), daysAgo(20), row.id);
    expect(recentReportRows(AGENT).live.map((r) => r.id)).toEqual([row.id]); // drafting: never ages
    expect(cancelReport(row.id)?.status).toBe('cancelled');
    const read = recentReportRows(AGENT);
    expect(read.live).toHaveLength(0);
    expect(read.settled.map((r) => r.id), 'the 7-day clock runs from the CANCEL, not the filing')
      .toEqual([row.id]);
  });
});

// With no recent rows there is no block at all: null, never an empty header.

describe('§3 an agent with no recent reports renders nothing at all', () => {
  it('no rows → null, not an empty header', () => {
    expect(buildReportStateInjection(AGENT)).toBeNull();
    expect(renderReportStateBlock([])).toBeNull();
  });

  it('a SETTLED row outside the window → still null (126 of 138 agents on the owner\'s box are this case)', () => {
    seedReport({ id: 'ancient', status: 'cancelled', updatedAt: daysAgo(REPORT_STATE_WINDOW_DAYS + 1) });
    const read = recentReportRows(AGENT);
    expect(read.settled).toHaveLength(0);
    expect(read.live).toHaveLength(0);
    expect(buildReportStateInjection(AGENT)).toBeNull();
  });
});

// The read is bounded, and an elided list says so instead of implying completeness.

describe('§4 the read is bounded and says so', () => {
  it(`at most ${REPORT_STATE_MAX_ROWS} rows, newest change first`, () => {
    for (let i = 0; i < REPORT_STATE_MAX_ROWS + 3; i++) {
      seedReport({ id: `row-${i}`, status: 'cancelled', updatedAt: daysAgo(i * 0.01) });
    }
    const read = recentReportRows(AGENT);
    expect(read.settled).toHaveLength(REPORT_STATE_MAX_ROWS);
    expect(read.settledInWindow).toBe(REPORT_STATE_MAX_ROWS + 3);
    expect(read.settled[0].id).toBe('row-0'); // newest updated_at
    const b = block();
    expect((b.match(/^\d+\. /gm) ?? [])).toHaveLength(REPORT_STATE_MAX_ROWS);
    expect(b).toContain(`these are the ${REPORT_STATE_MAX_ROWS} most recently changed of ${REPORT_STATE_MAX_ROWS + 3}`);
    expect(b).toContain('Older WITHDRAWN/FILED reports are not listed');
  });

  it('inside the cap it claims completeness for the LIVE set, and nothing wider', () => {
    seedReport({ id: 'one', status: 'cancelled', updatedAt: daysAgo(0) });
    const b = block();
    expect(b).toContain('Every report of yours that is still LIVE is listed above, however old it is');
    expect(b).toContain('anything not listed is settled, and not a card on their dashboard');
    expect(b).not.toContain('Older WITHDRAWN/FILED reports are not listed');
  });

  it('F3 the WIDEST REALISTIC shape is measured, not the cheapest one: five distinct states', () => {
    const states = ['awaiting_approval', 'drafting', 'approved', 'cancelled', 'posted'];
    states.forEach((status, i) => seedReport({
      id: `0000000${i}-1111-4000-8000-000000000000`, status, updatedAt: daysAgo(i * 0.01),
      issueUrl: status === 'posted' ? 'https://github.com/d-cornerpin/dojo-report-live-test/issues/123' : undefined,
    }));
    const b = block();
    // Five distinct states force every legend line, the widest shape the block can take.
    for (const word of ['WITHDRAWN means', 'UNFINISHED means', 'PREVIEW CARD UP means',
      'APPROVED, SENDING means', 'FILED means']) expect(b).toContain(word);
    const bytes = Buffer.byteLength(b, 'utf8');
    expect(bytes).toBeGreaterThan(2_000);           // it really is the wide one
    expect(bytes, 'measured 2,262 B — the guard is set from the measurement, with headroom for '
      + 'one more state word, and NOT from the cheapest fixture').toBeLessThan(2_400);
  });

  it('F1 the PATHOLOGICAL bound: the live cap is the ceiling, and hitting it withholds the claim', () => {
    // The live cap is the only bound: non-terminal rows never age out and are never elided.
    for (let i = 0; i <= REPORT_STATE_LIVE_CAP; i++) {
      seedReport({ id: `live-${String(i).padStart(2, '0')}`, status: 'awaiting_approval', updatedAt: daysAgo(i * 0.01) });
    }
    const read = recentReportRows(AGENT);
    expect(read.live).toHaveLength(REPORT_STATE_LIVE_CAP);
    expect(read.liveTruncated).toBe(true);
    const b = block();
    expect(b).toContain('⚠ INCOMPLETE');
    expect(b).toContain('Do NOT tell the user that nothing of theirs is pending');
    expect(b, 'the false negative claim is the F1 defect — it must be absent here')
      .not.toContain('anything not listed is settled');
    expect(Buffer.byteLength(b, 'utf8'), 'measured 4,033 B at the cap with five settled rows')
      .toBeLessThan(4_600);
  });
});

// The block lives in the volatile tail: it never ticks and never moves the cached prefix.

describe('§5 it does not tick, and it does not touch the prefix', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('byte-identical 90 minutes later — the clock is not a source', () => {
    // Seed from the real clock: the settled filter reads SQLite's now, which fake timers cannot move.
    const t0 = new Date();
    seedReport({ id: 'still-1', status: 'cancelled', updatedAt: daysAgo(0) });
    seedReport({ id: 'still-2', status: 'awaiting_approval', updatedAt: daysAgo(0) });

    vi.useFakeTimers();
    vi.setSystemTime(t0);
    const before = block();
    expect(before, 'the SETTLED row is outside SQL\'s horizon — the fixture, not the product')
      .toContain('WITHDRAWN');

    vi.setSystemTime(new Date(t0.getTime() + 90 * 60_000));
    expect(block(), 'a relative time term would have re-billed this block at every bucket boundary')
      .toBe(before);
  });

  // Both sides of the horizon, seeded on the database clock so the edge holds on any date.
  it('the 7-day horizon is the same edge for the fixture and for production, both ways', () => {
    const inside = seedReportAtDbTime('edge-in', 'cancelled', `-${REPORT_STATE_WINDOW_DAYS} days`, '+1 minute');
    const outside = seedReportAtDbTime('edge-out', 'cancelled', `-${REPORT_STATE_WINDOW_DAYS} days`, '-1 minute');

    // PRODUCTION's own answer, read from the reader rather than inferred from the rendering.
    const rows = recentReportRows(AGENT);
    const settledIds = rows.settled.map(r => r.id);
    expect(settledIds, `a row 1 minute INSIDE the ${REPORT_STATE_WINDOW_DAYS}-day horizon was dropped`)
      .toContain(inside);
    expect(settledIds, `a row 1 minute OUTSIDE the ${REPORT_STATE_WINDOW_DAYS}-day horizon was kept`)
      .not.toContain(outside);
    // The in-window total counts the same edge, so the elision sentence agrees with the list.
    expect(rows.settledInWindow, 'the horizon total and the horizon list disagree at the edge').toBe(1);

    // And the rendered block agrees with the reader at the edge.
    const b = block();
    expect(b, 'the row inside the horizon never reached the block').toContain('WITHDRAWN');
    expect(b, 'the row outside the horizon was rendered anyway').not.toContain('edge-out');
  });

  it('F5 THE SUPERSEDING SENTENCE, on its own: the whole point of the lane, in one clause', () => {
    seedReport({ id: 'sup-1', status: 'cancelled', updatedAt: daysAgo(0) });
    const b = block();
    // (i) it supersedes, and says what it supersedes, the agent's own replies included.
    expect(b).toContain('This supersedes every earlier mention of a report in this conversation');
    expect(b).toContain('including your own replies');
    expect(b).toContain('those were true when written and this is true NOW');
    // (ii) it states the consent gate, so "filed" cannot be read as "sent".
    expect(b).toContain('A report reaches the Dojo ONLY when the user presses Post');
    for (const phrase of ['sitting on your dashboard', 'preview card', 'waiting for you to press Post']) {
      expect(b).toContain(phrase);
    }
    expect(b).toContain('not listed below as PREVIEW CARD UP');
    expect(b).toContain('history and no longer applies');
    expect(b).toContain('do not repeat it as the current state');
  });

  it('CONTROL — when a row actually changes, the bytes change', () => {
    // The after-assertion names the new row line: a row that vanished would satisfy it too.
    const id = seedReportAtDbTime('ctrl', 'awaiting_approval');
    const before = block();
    expect(before, 'the live row did not render at all — the fixture, not the product')
      .toContain(`${id}: PREVIEW CARD UP`);

    // The row really changes, and stays INSIDE the horizon so the change is a re-render.
    db().prepare(
      "UPDATE dojo_reports SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?",
    ).run(id);
    const after = block();
    expect(after, 'a cancelled row inside the horizon did not re-render as WITHDRAWN')
      .toContain(`${id}: WITHDRAWN`);
    expect(after, 'the bytes did not change when the row changed').not.toBe(before);
    expect(after, 'the old state is still being claimed for this row')
      .not.toContain(`${id}: PREVIEW CARD UP`);
    expect(after.length, 'the block collapsed — this control is passing on an absence again')
      .toBeGreaterThan(0);

    // The other direction: past the horizon the same row must be excluded, asserted deliberately.
    db().prepare(
      `UPDATE dojo_reports SET updated_at = datetime('now', ?, '-1 minute') WHERE id = ?`,
    ).run(`-${REPORT_STATE_WINDOW_DAYS} days`, id);
    expect(recentReportRows(AGENT).settled.map(r => r.id),
      `a terminal row past the ${REPORT_STATE_WINDOW_DAYS}-day horizon was still served`)
      .not.toContain(id);
    expect(block(), 'an aged-out terminal row still rendered').toBe('');
  });


  // Every module specifier a file imports, whatever syntax carried it.
  function importSpecifiers(src: string): string[] {
    const out: string[] = [];
    for (const re of [
      /\bfrom\s*['"]([^'"]+)['"]/g,
      /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
      /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
      /\bimport\s+['"]([^'"]+)['"]/g,
    ]) for (const m of src.matchAll(re)) out.push(m[1]);
    return out;
  }
  // Does this specifier resolve to this module, under any extension the resolver accepts?
  const resolvesToLane = (spec: string): boolean =>
    spec.replace(/\.(?:[cm]?[jt]sx?)$/, '').split('/').pop() === 'state-lane';

  it('F2 the importer reader is CLOSED: a fixture table of caught and ignored specifiers', () => {
    const CAUGHT = [
      "import { x } from '../../../../report/state-lane.js';",
      "import { x } from '../../../../report/state-lane';",
      "import { x } from '../report/state-lane.ts';",
      "import { x } from './state-lane';",
      "import { x } from './state-lane.mjs';",
      "const { x } = await import('../../report/state-lane.js');",
      "export { x } from '../report/state-lane';",
      "import '../report/state-lane.js';",
    ];
    const IGNORED = [
      "import { x } from '../report/state-lane-extra.js';",
      "import { x } from '../report/state-laneX';",
      "import { x } from '../memory/recall-lane.js';",
      "// a comment naming report/state-lane.js is not an import",
      "const s = 'report/state-lane.js';                        // a string is not an import",
    ];
    for (const line of CAUGHT) {
      expect(importSpecifiers(line).some(resolvesToLane), line).toBe(true);
    }
    for (const line of IGNORED) {
      expect(importSpecifiers(line).some(resolvesToLane), line).toBe(false);
    }
    // The basename rule is exact only while ONE module in the tree carries that name.
    const named: string[] = [];
    const walkNames = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== '__tests__') walkNames(abs); continue; }
        if (/^state-lane\.[cm]?[jt]sx?$/.test(e.name)) named.push(abs);
      }
    };
    walkNames(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
    expect(named).toHaveLength(1);
  });

  it('THE PREFIX CANNOT MOVE: one importer, and it is the POST-assembly tail step', () => {
    const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const importers: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== '__tests__') walk(abs); continue; }
        if (!e.name.endsWith('.ts') || e.name.endsWith('.test.ts')) continue;
        if (importSpecifiers(fs.readFileSync(abs, 'utf8')).some(resolvesToLane)) {
          importers.push(path.relative(src, abs));
        }
      }
    };
    walk(src);
    expect(importers).toEqual(['agent/v2/steps/call-llm/pre-call-injections.ts']);
  });
});

// One word, two meanings: the tool and the lane must say the same thing about delivery.

// The lane's reserved DELIVERY words: they mean the report reached the Dojo builders.
const RESERVED_DELIVERY_WORDS = ['filed', 'posted', 'sent', 'delivered', 'published'];

describe('§5b the tool and the lane speak one vocabulary', () => {
  it('the SUBMIT result contains none of the lane\'s reserved delivery words', () => {
    const head = submitHead('acf33045-1111-4000-8000-000000000000');
    for (const word of RESERVED_DELIVERY_WORDS) {
      expect(new RegExp(`\\b${word}\\b`, 'i').test(head),
        `the submit result says "${word}" about a row that has reached nobody — that is the round-5 red`)
        .toBe(false);
    }
    // And it says what is true now, in the lane's own words.
    expect(head).toContain('Submitted as');
    expect(head).toContain('PREVIEW CARD UP');
    expect(head).toContain('NOTHING has reached the Dojo builders');
    expect(head).toMatch(/pressing Post/);
    expect(head).toContain('you cannot press it for them');
  });

  it('the lane renders the reserved word ONLY for a row that really reached the builders', () => {
    seedReport({ id: 'vocab-posted', status: 'posted', updatedAt: daysAgo(0), issueUrl: 'https://example.invalid/i/1' });
    expect(block()).toContain(': FILED');
    db().prepare('DELETE FROM dojo_reports').run();
    // Every NOT-delivered state: the reserved word may not appear as a row's state word.
    for (const status of ['awaiting_approval', 'drafting', 'approved', 'cancelled']) {
      db().prepare('DELETE FROM dojo_reports').run();
      seedReport({ id: `vocab-${status}`, status, updatedAt: daysAgo(0) });
      const rows = block().split('\n').filter((l) => /^\d+\. /.test(l)).join('\n');
      expect(rows, `a ${status} row may not wear a delivery word`).not.toMatch(/: FILED|: POSTED|: SENT/);
    }
  });

  it('gather and draft keep their NEGATIVE uses — round 1\'s fix, true under both readings', () => {
    // Pinned so a future vocabulary sweep cannot delete this deliberate denial of the delivery words.
    const g = gatherHead('abc', { askedFor: '20 turns', turns: 20, minutes: 120, truncated: false } as never).join('\n');
    expect(g).toContain('NOTHING IS FILED');
    expect(g).toContain('Do not tell them it is filed');
    expect(draftHead('abc', 'permission', 'sig').join('\n')).toContain('STILL NOT FILED');
  });
});

// The wiring: one declared, protected injection site.

describe('§6 one injection site, declared and protected', () => {
  it('the lane id is declared in the post-budget table, so the repair may never drop it', () => {
    expect(POST_BUDGET_ENTRY_LANE['engine.report-state']).toBe('lane.loop-tail');
    expect(isProtectedLaneId('lane.loop-tail')).toBe(true);
  });
});

// An export is a file on this box, not a delivery: it must never borrow the word for one.

describe('§5c an exported report is not described as filed', () => {
  it('a posted row with only an export path renders EXPORTED, not FILED', () => {
    seedReport({
      id: 'e-1', status: 'posted', updatedAt: daysAgo(0),
      exportPath: '~/.dojo/reports/e-1/report.md',
    });
    const b = block();

    expect(b, 'the exported row is not shown at all').toContain('e-1');
    expect(b, 'a file on this box is still called EXPORTED nowhere').toContain('EXPORTED TO THIS BOX');
    // The reserved delivery word may not appear for a row that reached nobody, row or legend.
    expect(b, 'a local export borrowed the word reserved for a delivery').not.toContain('FILED');
    expect(b, 'the legend still defines this row as having reached the builders')
      .not.toContain('FILED means it reached the builders');
    expect(b).toContain('has NOT reached the Dojo builders');
    expect(b, 'the path is offered as though someone else could open it').toContain('written to ');
  });

  it('a genuinely posted row is UNAFFECTED — this is a split, not a hedge', () => {
    seedReport({
      id: 'p-real', status: 'posted', updatedAt: daysAgo(0),
      issueUrl: 'https://example.invalid/issues/41',
    });
    const b = block();

    expect(b).toContain('FILED');
    expect(b, 'the FILED definition was weakened for the case it was written for')
      .toContain('FILED means it reached the builders, at the link shown.');
    expect(b).toContain('https://example.invalid/issues/41');
    expect(b, 'a tracker delivery was relabelled as a local export').not.toContain('EXPORTED TO THIS BOX');
  });

  it('a row carrying BOTH is a delivery: the issue URL wins', () => {
    // A row with both is a delivery: the tracker link is the stronger fact triage can act on.
    seedReport({
      id: 'p-both', status: 'posted', updatedAt: daysAgo(0),
      issueUrl: 'https://example.invalid/issues/42', exportPath: '/tmp/also-written.md',
    });
    const b = block();
    expect(b).toContain('FILED');
    expect(b).toContain('https://example.invalid/issues/42');
    expect(b, 'a delivered report was downgraded to an export because a file also exists')
      .not.toContain('EXPORTED TO THIS BOX');
  });

  it('the two legends coexist when both shapes are present', () => {
    seedReport({ id: 'm-filed', status: 'posted', updatedAt: daysAgo(0), issueUrl: 'https://example.invalid/issues/7' });
    seedReport({ id: 'm-exported', status: 'posted', updatedAt: daysAgo(0), exportPath: '/tmp/m.md' });
    const b = block();
    expect(b).toContain('FILED means it reached the builders');
    expect(b).toContain('EXPORTED TO THIS BOX means');
  });
});
