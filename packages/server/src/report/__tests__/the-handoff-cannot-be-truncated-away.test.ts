// Proves a dojo_report result keeps its id, its not-yet-filed state and its next-call
// instruction in the first 2,000 characters, over evidence big enough to be truncated.
import { describe, it, expect, beforeEach, vi } from 'vitest';

/** The log reader is the one collector with no table behind it, so the rows are handed in. */
const logRows: { timestamp: string; level: string; component: string; message: string;
  agentId?: string; meta?: Record<string, unknown> }[] = [];

vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return {
    createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }),
    setLogLevel: noop,
    setLogBroadcast: noop,
    readLogEntries: (opts?: { limit?: number }) => logRows.slice(0, opts?.limit ?? 100),
  };
});

import { getDb } from '../../db/connection.js';
import { runMigrations } from '../../db/migrations.js';
import { reportHandlers } from '../../agent/tools/cat/report.js';
import { admitToolResult } from '../../agent/tools/index.js';
const engineView = (tool: string, content: string): string => admitToolResult(tool, 'call-report', content).content;
import { toolDefinitions } from '../../agent/tools/definitions.js';
import { registryToolDefinitions } from '../../agent/tools/registry.js';
import { gatherEvidence } from '../gather.js';
import { getReport } from '../store.js';
import { FAILURE_LANES } from '../signature.js';
import {
  ATTACHMENT_ECHO_CHARS, BUNDLE_SECTION_CHARS, FIELD_TOO_LARGE, REPORT_RESULT_TARGET_TOKENS,
  boundBundleSections,
} from '../bounds.js';
import { COLLECTOR_CAPS } from '../window.js';
import type { ToolCall } from '@dojo/shared';
import { FX, FXID } from '../../../../../deploy/checks/fixture-vocabulary.mjs';

const AGENT = `${FXID.n4}-handoff`;

/** The engine's own numbers, read from the definition rather than copied into this file. */
const CAP_TOKENS = toolDefinitions.find(d => d.name === 'dojo_report')!.maxResultTokens!;
const CAP_CHARS = CAP_TOKENS * 4;

// A truncation that leaves this many characters always leaves the whole hand-off intact.
const HEAD_CHARS = 2_000;

const BRIEF_ARGS = {
  title: 'A tool result lost its own instruction to a size cap',
  what_happened: 'The step that follows was cut off the end of a tool result.',
  what_should_have_happened: 'The instruction should survive any trim of the evidence.',
  why_it_went_wrong: 'The instruction sat behind an unbounded payload.',
  fix_ideas: 'Put the instruction first and bound the payload.',
};

const call = async (args: Record<string, unknown>): Promise<{ content: string; isError: boolean }> =>
  reportHandlers.dojo_report({
    agentId: AGENT, name: 'dojo_report', args, callId: 'c1', toolCall: {} as ToolCall,
  });

const idIn = (content: string): string => {
  const id = /Report ([0-9a-f-]{36}) opened/.exec(content)?.[1];
  expect(id, `no report id in: ${content.slice(0, 300)}`).toBeTruthy();
  return id!;
};

// Rows are stamped at the database's own clock, or the tool's window would miss them all.

function base(): void {
  const db = getDb();
  db.prepare("INSERT OR IGNORE INTO providers (id, name, type, auth_type) VALUES ('p-h', 'P', 'anthropic', 'none')").run();
  db.prepare("INSERT OR IGNORE INTO models (id, provider_id, name, api_model_id) VALUES ('m-h', 'p-h', 'M', 'm')").run();
  db.prepare(`INSERT OR IGNORE INTO agents (id, name, model_id, status) VALUES (?, '${FX.n4}', 'm-h', 'idle')`).run(AGENT);
}

/** A log entry of a realistic weight (the dev box's `prompt cache usage` line is ~300 bytes). */
function logEntry(i: number, extra?: Record<string, unknown>): typeof logRows[number] {
  return {
    timestamp: new Date().toISOString(), level: 'info', component: 'model',
    message: 'prompt cache usage', agentId: AGENT,
    meta: { promptTokens: 30_922 + i, cachedTokens: 18_944, cacheCreationTokens: 0,
      requestType: 'agent_turn', latencyMs: 4_211, note: `call ${i} ` + 'x'.repeat(200), ...extra },
  };
}

/** A body far past every cap, in every collector at once. Newest rows are inserted last. */
function seedOversize(logCount = 200): void {
  base();
  const db = getDb();
  const longPath = `/Users/someone/Documents/${'deep-folder/'.repeat(12)}quarterly.pdf`;
  const longDetail = `denied by a gate: ${'reason text '.repeat(25)}`;
  for (let i = 1; i <= 30; i++) {
    db.prepare(
      `INSERT INTO turns (agent_id, turn_number, kind, subject_kind, answered, effectful_calls,
                          started_at, ended_at, exit_reason)
       VALUES (?, ?, 'user', 'conv', 0, 2, datetime('now'), datetime('now'), 'brake')`,
    ).run(AGENT, i);
  }
  for (let i = 1; i <= 70; i++) {
    db.prepare(
      `INSERT INTO cost_records (id, agent_id, provider_id, model_id, request_type,
                                 input_tokens, output_tokens, cost_usd, created_at)
       VALUES (?, ?, 'p-h', 'm-h', 'agent_turn', ?, 1, 0, datetime('now'))`,
    ).run(`cr-${i}`, AGENT, i);
  }
  for (let i = 1; i <= 210; i++) {
    db.prepare(
      `INSERT INTO audit_log (id, agent_id, action_type, target, result, detail, call_id, created_at)
       VALUES (?, ?, 'file_read', ?, 'denied', ?, ?, datetime('now'))`,
    ).run(`al-${i}`, AGENT, `${longPath}?${i}`, longDetail, `call_${i}`);
    db.prepare(
      `INSERT INTO messages (id, agent_id, role, lane, content, display_kind, display_tier,
                             turn_number, provenance, authorized, token_count, created_at)
       VALUES (?, ?, 'assistant', 'owner', ?, 'agent-text', 'agent-only', 1, 'live', 1, 10, ?)`,
    ).run(`msg-${i}`, AGENT, JSON.stringify([
      { type: 'tool_use', id: `call_${i}`, name: 'file_read', input: { path: `${longPath}?${i}` } },
    ]), Date.now());
  }
  for (let i = 1; i <= 30; i++) {
    db.prepare(
      `INSERT INTO agent_tool_failures (agent_id, signature, tool_name, hit_count, last_at)
       VALUES (?, ?, 'file_read', ?, datetime('now'))`,
    ).run(AGENT, `sig-${i}`, i);
    db.prepare(
      `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent,
                         wakes, closes_thread, opened_at, updated_at)
       VALUES (?, 'task', ?, 'owner', 'conv', 'c1', 'open', 'FYI', 0, 0, ?, ?)`,
    ).run(`w-${i}`, AGENT, Date.now(), Date.now());
  }
  for (let i = 1; i <= logCount; i++) logRows.push(logEntry(i));
}

/** What the collectors would return with no size bound: the non-vacuity guard below. */
function rawEvidenceChars(): number {
  const db = getDb();
  const rows = (sql: string, ...p: unknown[]): unknown[] => db.prepare(sql).all(...p);
  return JSON.stringify([
    logRows,
    rows('SELECT * FROM audit_log WHERE agent_id = ?', AGENT),
    rows('SELECT * FROM cost_records WHERE agent_id = ?', AGENT),
    rows('SELECT * FROM turns WHERE agent_id = ?', AGENT),
  ]).length;
}

beforeEach(() => {
  runMigrations();
  const db = getDb();
  for (const t of ['turns', 'audit_log', 'agent_tool_failures', 'cost_records', 'work', 'messages']) {
    db.prepare(`DELETE FROM ${t} WHERE agent_id = ?`).run(AGENT);
  }
  db.prepare('DELETE FROM dojo_reports WHERE agent_id = ?').run(AGENT);
  logRows.length = 0;
});

describe('the truth and the instruction ride at the head, where truncation cannot reach them', () => {
  it('1 — the first 2,000 characters carry the id, the not-yet-filed truth and the whole next call', async () => {
    seedOversize();
    // Non-vacuity: a body that never passed the engine's cap would prove nothing here.
    expect(rawEvidenceChars(), 'the seeded body is not big enough to be a test of a size bound')
      .toBeGreaterThan(CAP_CHARS);

    const gathered = await call({ phase: 'gather' });
    expect(gathered.isError, gathered.content).toBe(false);
    const id = idIn(gathered.content);
    const head = gathered.content.slice(0, HEAD_CHARS);

    expect(head, 'the report id is not in the head').toContain(id);
    expect(head, 'the head does not say that nothing is filed yet').toContain('NOTHING IS FILED');
    expect(head).toContain('no preview card');
    expect(head, 'the head does not carry the next phase').toContain('phase="draft"');
    expect(head, 'the head names no report_id to draft against').toContain(`report_id="${id}"`);
    for (const lane of FAILURE_LANES) expect(head, `lane ${lane} is not offered in the head`).toContain(lane);
    expect(head, 'the shape-not-quotes rule is not in the head').toContain('no quotes from the conversation');
    expect(head, 'the head does not say a trimmed bundle is still draftable').toMatch(/does NOT block you/);
  });

  it('2 — the instruction comes BEFORE the evidence, which is the whole point of the order', async () => {
    seedOversize();
    const gathered = await call({ phase: 'gather' });
    const instructionAt = gathered.content.indexOf('phase="draft"');
    const evidenceAt = gathered.content.indexOf('EVIDENCE (local only');
    expect(instructionAt).toBeGreaterThanOrEqual(0);
    expect(evidenceAt).toBeGreaterThanOrEqual(0);
    expect(instructionAt, 'the hand-off sits behind the evidence again — a big bundle will eat it')
      .toBeLessThan(evidenceAt);
  });

  it('3 — the engine cap does not fire at all on a maximal body, and could not reach the head if it did', async () => {
    seedOversize();
    const gathered = await call({ phase: 'gather' });

    // The real production function, at the real registered cap for this tool.
    expect(engineView('dojo_report', gathered.content),
      'the engine truncated a bounded gather result — the budgets no longer fit the cap')
      .toBe(gathered.content);

    // A huge appended tail forces a real engine cut; the head must still hold the hand-off.
    const cut = engineView('dojo_report', `${gathered.content}\n${'y'.repeat(200_000)}`);
    expect(cut, 'the pointer never appeared — the result was shown whole').toContain('KEPT WHOLE, NOT ALL SHOWN');
    const cutHead = cut.slice(0, HEAD_CHARS);
    expect(cutHead, 'a truncated result lost the not-yet-filed truth').toContain('NOTHING IS FILED');
    expect(cutHead, 'a truncated result lost the hand-off — this is the round-1 red').toContain('phase="draft"');
  });

  it('4 — the row can still go all the way to the card over that same body', async () => {
    seedOversize();
    const gathered = await call({ phase: 'gather' });
    const id = idIn(gathered.content);

    const drafted = await call({ phase: 'draft', report_id: id, lane: 'other', ...BRIEF_ARGS });
    expect(drafted.isError, drafted.content).toBe(false);
    expect(getReport(id)?.status, 'the draft did not attach').toBe('drafting');

    const submitted = await call({ phase: 'submit', report_id: id });
    expect(submitted.isError, submitted.content).toBe(false);
    expect(getReport(id)?.status, 'the row never reached the owner — no card would exist')
      .toBe('awaiting_approval');
  });
});

describe('the evidence bundle is bounded by arithmetic, not by hope', () => {
  const SECTION_TOTAL = Object.values(BUNDLE_SECTION_CHARS).reduce((a, b) => a + b, 0);

  it('5 — a maximal body renders a whole result under the target, with the margin stated', async () => {
    seedOversize();
    const raw = rawEvidenceChars();
    const gathered = await call({ phase: 'gather' });
    const tokens = Math.ceil(gathered.content.length / 4);

    expect(raw, 'non-vacuity: the raw material was not over-cap').toBeGreaterThan(CAP_CHARS);
    expect(tokens, `a maximal gather result is ${tokens} tokens against a ${REPORT_RESULT_TARGET_TOKENS} target`)
      .toBeLessThanOrEqual(REPORT_RESULT_TARGET_TOKENS);
    expect(tokens, 'the result reaches the engine cap').toBeLessThan(CAP_TOKENS);
    // The bound is doing the work, and it is doing a LOT of it.
    expect(gathered.content.length).toBeLessThan(raw / 2);
  });

  it('6 — every section of the bundle is inside its own budget', () => {
    seedOversize();
    const bundle = gatherEvidence(AGENT, {}).bundle as Record<string, unknown[]>;
    for (const [name, budget] of Object.entries(BUNDLE_SECTION_CHARS)) {
      const section = bundle[name];
      expect(Array.isArray(section), `section ${name} is missing from the bundle`).toBe(true);
      // Measured the way the result renders it: pretty-printed, at its depth in the document.
      const rendered = JSON.stringify(section, null, 2).length;
      expect(rendered, `section ${name} rendered ${rendered} chars against a ${budget} budget`)
        .toBeLessThanOrEqual(budget + 4 * section.length + 8);
      expect(section.length, `section ${name} is empty — the clause above is vacuous`).toBeGreaterThan(0);
    }
  });

  it('7 — the budgets plus the head still fit the cap the tool declares', () => {
    // Sections plus this overhead (head, drop notes, window object) must fit the target.
    const OVERHEAD = 1_800 + 1_000 + 400;
    expect(Math.ceil((SECTION_TOTAL + OVERHEAD) / 4)).toBeLessThanOrEqual(REPORT_RESULT_TARGET_TOKENS);
    expect(REPORT_RESULT_TARGET_TOKENS, 'the target is not inside the engine cap').toBeLessThan(CAP_TOKENS);
    // The row caps are still the other half of the discipline, not replaced by this one.
    expect(COLLECTOR_CAPS.turns).toBeGreaterThan(0);
  });

  it('8 — every list section in the bundle HAS a budget, so nothing arrives unbounded', () => {
    // Without this census, dropping a budget blinds the per-section check to that section.
    seedOversize(20);
    const bundle = gatherEvidence(AGENT, {}).bundle as Record<string, unknown>;
    const lists = Object.entries(bundle)
      .filter(([k, v]) => Array.isArray(v) && k !== 'bounds').map(([k]) => k);
    expect(lists.length, 'no list sections found — the census is looking at the wrong object')
      .toBeGreaterThan(0);
    for (const name of lists) {
      expect(Object.keys(BUNDLE_SECTION_CHARS), `bundle section \`${name}\` carries no character budget`)
        .toContain(name);
    }
  });

  it('9 — the drop note is true of the drop that actually happened', async () => {
    seedOversize(66);
    const bundle = gatherEvidence(AGENT, {}).bundle as Record<string, unknown[]>;
    const notes = bundle.bounds as unknown as string[];
    const note = notes.find(n => n.startsWith('logs:'));
    expect(note, `no drop note for logs; notes were ${JSON.stringify(notes)}`).toBeTruthy();

    const m = /logs: showing the (\d+) newest of (\d+) rows this collector returned/.exec(note!);
    expect(m, `the note does not say K of N: ${note}`).toBeTruthy();
    expect(Number(m![1]), 'the note claims a count the bundle does not carry')
      .toBe((bundle.logs as unknown[]).length);
    expect(Number(m![2]), 'the note claims a total the collector never returned').toBe(66);

    // N is the collector's capped return, never a window population nobody counted.
    expect(note, 'the note calls the collector\'s capped count a window population again')
      .not.toMatch(/of \d+ collected in this window/);
    expect(note, 'the note does not warn that the collector is row-capped, so the reader takes N '
      + 'for a census').toContain('collectors are row-capped');
    expect(Number(m![1]), 'nothing was dropped, so the note is a lie in the other direction')
      .toBeLessThan(66);
    expect(Number(m![1]), 'the bound kept nothing — a note is not a substitute for evidence')
      .toBeGreaterThan(0);
  });

  // One oversized row is shrunk in place instead of emptying the section, and the note says so.
  it('10 — one fat row cannot empty a section: it is shrunk in place, and the note says so', () => {
    seedOversize(12);
    const FAT = 'Z'.repeat(BUNDLE_SECTION_CHARS.logs + 2_000);
    logRows.unshift(logEntry(0, { blob: FAT }));   // newest, and alone over the logs budget

    const bundle = gatherEvidence(AGENT, {}).bundle as Record<string, unknown[]>;
    const logs = bundle.logs;
    expect(logs.length, 'ONE oversized row emptied the whole section — the F1 defect').toBeGreaterThan(0);

    const kept = logs[0] as { message?: unknown; timestamp?: unknown; meta?: Record<string, unknown> };
    // The small fields are the ones worth keeping, and they survived.
    expect(kept.message, 'the shrink threw away the row instead of its fat field').toBe('prompt cache usage');
    expect(kept.timestamp).toBeTruthy();
    expect(JSON.stringify(kept), 'the fat field rode in whole — the budget does not hold').not.toContain(FAT);
    expect(JSON.stringify(kept), 'the shrink is silent — a marker must name what was cut')
      .toContain(FIELD_TOO_LARGE);

    // The budget still binds, with the same tolerance clause 6 uses.
    const rendered = JSON.stringify(logs, null, 2).length;
    expect(rendered).toBeLessThanOrEqual(BUNDLE_SECTION_CHARS.logs + 4 * logs.length + 8);

    const note = (bundle.bounds as unknown as string[]).find(n => n.startsWith('logs:'));
    expect(note, 'a shrunken section said nothing about it').toBeTruthy();
    expect(note!, 'the note blames older entries for a drop the newest row caused')
      .toMatch(/that one entry was itself over this section's size budget/);
    expect(note!, 'the note claims a count the section does not carry')
      .toContain(`showing the ${logs.length} newest of 13`);
  });

  // Each drop note names the order its own collector actually ranks by.
  it('11 — every drop note names the order its own prefix is actually in', () => {
    seedOversize(66);
    const bundle = gatherEvidence(AGENT, {}).bundle as Record<string, unknown[]>;
    const notes = bundle.bounds as unknown as string[];
    const ORDER_OF: Record<string, string> = {
      logs: 'newest', turns: 'newest', auditLog: 'newest', toolCalls: 'newest', calls: 'newest',
      work: 'most recently updated', toolFailures: 'most-hit',
    };
    expect(notes.length, 'nothing dropped — this clause would be vacuous').toBeGreaterThan(2);
    for (const note of notes) {
      const name = note.slice(0, note.indexOf(':'));
      const order = ORDER_OF[name];
      expect(order, `no declared ordering for section \`${name}\``).toBeTruthy();
      expect(note, `the note for \`${name}\` describes its prefix as something other than ${order}`)
        .toContain(`showing the ${(bundle[name] as unknown[]).length} ${order} of `);
    }
    // toolFailures ranks by hit count, so a note calling its prefix "newest" would be false.
    const failures = notes.find(n => n.startsWith('toolFailures:'));
    expect(failures, 'toolFailures did not drop — the F3 case is untested here').toBeTruthy();
    expect(failures!, 'a hit-count ranking is being called "newest"').not.toContain('newest');
  });
});

const MARKER = 'SPARROW-LEDGER-9931';

describe('a report about a report refers to it by id and never re-swallows its text', () => {

  it('12 — this tool\'s own arguments never come back as evidence, and the call still does', () => {
    seedOversize(20);
    logRows.unshift(logEntry(0, {
      tool: 'dojo_report',
      args: { phase: 'draft', report_id: 'earlier', title: MARKER, what_happened: MARKER.repeat(80) },
    }));
    // Non-vacuity: the payload really is in what the reader hands over.
    expect(JSON.stringify(logRows)).toContain(MARKER);

    const bundle = gatherEvidence(AGENT, {}).bundle;
    const text = JSON.stringify(bundle);
    expect(text, 'the last report\'s write-up rode back into the next report\'s evidence')
      .not.toContain(MARKER);
    // The FACT of the call is evidence and stays; only the payload is replaced.
    expect(text, 'the row itself was dropped — that this tool ran is real evidence').toContain('dojo_report');
    expect(text).toContain('omitted');
  });

  it('13 — the discriminator names a tool that still exists, so a rename cannot make it vacuous', () => {
    expect(registryToolDefinitions().some(d => d.name === 'dojo_report')).toBe(true);
  });

  // Dropping the agent's payload keeps the platform's own error text, which is not agent text.
  it('14 — the platform\'s own explanation of a failed report call survives the exclusion', () => {
    const WHY = 'lane must be one of [tool-error, wrong-answer, silence, permission, other]';
    seedOversize(8);
    logRows.unshift({
      timestamp: new Date().toISOString(), level: 'warn', component: 'tools',
      message: 'Tool call rejected by the schema-validation boundary', agentId: AGENT,
      meta: { tool: 'dojo_report', error: WHY, args: { title: MARKER } },
    });
    const text = JSON.stringify(gatherEvidence(AGENT, {}).bundle);
    expect(text, 'the agent\'s own write-up came back as evidence').not.toContain(MARKER);
    expect(text, 'the reason the last report call FAILED was deleted with the payload').toContain(WHY);
    expect(text, 'the note does not name what it actually dropped').toContain('args —');
  });

  it('15 — a row of this tool\'s that carried no payload is returned untouched, with no false claim', () => {
    seedOversize(8);
    logRows.unshift({
      timestamp: new Date().toISOString(), level: 'warn', component: 'tools',
      message: 'Blocked tools_policy-denied tool call', agentId: AGENT,
      meta: { tool: 'dojo_report' },
    });
    const logs = (gatherEvidence(AGENT, {}).bundle as Record<string, unknown[]>).logs;
    const row = logs.find(r => (r as { message?: string }).message === 'Blocked tools_policy-denied tool call');
    expect(row, 'the row vanished').toBeTruthy();
    expect((row as { meta?: Record<string, unknown> }).meta,
      'a row that never had arguments was told its arguments were omitted')
      .toEqual({ tool: 'dojo_report' });
  });
});

describe('the draft phase obeys the same two laws — order AND size', () => {
  it('16 — `submit` is named before the attachment that can grow past the cap', async () => {
    seedOversize(20);
    const id = idIn((await call({ phase: 'gather' })).content);
    const drafted = await call({ phase: 'draft', report_id: id, lane: 'permission', ...BRIEF_ARGS });
    expect(drafted.isError, drafted.content).toBe(false);

    const head = drafted.content.slice(0, HEAD_CHARS);
    expect(head, 'the draft result does not say it is still not filed').toContain('STILL NOT FILED');
    expect(head, 'the draft result does not name the submit call in its head').toContain('phase="submit"');
    expect(drafted.content.indexOf('phase="submit"'),
      'the submit hand-off sits behind the attachment — the round-1 red, one phase later')
      .toBeLessThan(drafted.content.indexOf('MACHINE-BUILT ATTACHMENT'));
  });

  // A maximal window's draft result stays inside the target, so the engine cap never fires.
  it('17 — a maximal window\'s draft result is bounded, and the engine cap does not fire', async () => {
    seedOversize(200);
    const id = idIn((await call({ phase: 'gather' })).content);
    const drafted = await call({ phase: 'draft', report_id: id, lane: 'other', ...BRIEF_ARGS });
    expect(drafted.isError, drafted.content).toBe(false);

    const tokens = Math.ceil(drafted.content.length / 4);
    expect(tokens, `the draft result is ${tokens} tokens against a ${REPORT_RESULT_TARGET_TOKENS} target`)
      .toBeLessThanOrEqual(REPORT_RESULT_TARGET_TOKENS);
    expect(engineView('dojo_report', drafted.content),
      'the engine truncated the draft result — the echo budgets no longer fit the cap')
      .toBe(drafted.content);
    // Non-vacuity: there really was a maximal attachment to trim.
    const stored = getReport(id)!.telemetry as Record<string, unknown[]>;
    expect(stored.tools.length, 'nothing was big enough to need bounding').toBeGreaterThan(20);
  });

  it('18 — the STORED attachment is whole; only the echo is trimmed, and the result says so', async () => {
    seedOversize(200);
    const id = idIn((await call({ phase: 'gather' })).content);
    const drafted = await call({ phase: 'draft', report_id: id, lane: 'other', ...BRIEF_ARGS });

    const stored = getReport(id)!.telemetry as Record<string, unknown[]>;
    const echoed = JSON.parse(drafted.content.slice(drafted.content.indexOf('{'))) as Record<string, unknown[]>;
    // This assertion leads so a bounded stored attachment fails with its own message.
    expect(stored.tools.length, 'THE PUBLISHED ATTACHMENT WAS BOUNDED — the echo\'s trim reached the row')
      .toBe(COLLECTOR_CAPS.toolCalls);
    expect(echoed.tools.length, 'the echo was not trimmed — this clause is vacuous')
      .toBeLessThan(stored.tools.length);
    expect(echoed.echoBounds, 'the trimmed copy does not say what it left out').toBeTruthy();
    expect(JSON.stringify(echoed.echoBounds)).toContain('tools: showing the ');

    const head = drafted.content.slice(0, HEAD_CHARS);
    expect(head, 'nothing tells the agent a truncated draft result is harmless — it will draft again')
      .toMatch(/nothing is lost and nothing needs redoing: submit, do not draft/);
    expect(head, 'the head does not say the stored attachment is the complete one')
      .toContain('the stored attachment is complete');
  });

  it('19 — every array in the attachment has an echo budget, so none of it is unbounded', async () => {
    seedOversize(30);
    const id = idIn((await call({ phase: 'gather' })).content);
    await call({ phase: 'draft', report_id: id, lane: 'other', ...BRIEF_ARGS });
    const stored = getReport(id)!.telemetry as Record<string, unknown>;
    const arrays = Object.entries(stored).filter(([, v]) => Array.isArray(v)).map(([k]) => k);
    expect(arrays.length, 'no arrays found — the census is reading the wrong object').toBeGreaterThan(0);
    for (const name of arrays) {
      expect(Object.keys(ATTACHMENT_ECHO_CHARS), `attachment array \`${name}\` carries no echo budget`)
        .toContain(name);
    }
  });
});

// The shrink note describes the shrink that actually happened, in each of its outcomes.

describe('the shrink note describes the shrink that actually happened', () => {
  /** A section of exactly one row, bounded hard enough that the row cannot fit whole. */
  const boundOne = (row: unknown, budget: number): { kept: unknown; note: string } => {
    const out = boundBundleSections({ logs: [row] }, { logs: budget });
    expect(out.notes, 'nothing was said about a row that could not fit').toHaveLength(1);
    return { kept: (out.sections.logs as unknown[])[0], note: out.notes[0] };
  };

  it('20 — a row thrown away for a stand-in does NOT claim its fields were replaced', () => {
    // (a) a non-object row: `shrinkToFit`'s first branch. The row is GONE, not shrunk.
    const scalar = boundOne('S'.repeat(9_000), 1_000);
    // The size is the one fact a stand-in still owes the reader (9,002 rendered, with quotes).
    expect(JSON.stringify(scalar.kept), 'the stand-in did not record the size').toMatch(/900\d/);
    expect(scalar.note, 'the note claims fields were replaced on a row that has no fields')
      .not.toMatch(/fields were replaced with a marker/);
    expect(scalar.note, 'the note does not say the row itself could not be carried')
      .toMatch(/too large to include|only its size/i);

    // (b) a row whose KEY NAMES alone overflow: `shrinkToFit`'s last resort, same lie.
    const wide: Record<string, string> = {};
    for (let i = 0; i < 300; i++) wide[`field_name_number_${i}_padded_out_to_sixty_characters`] = 'v';
    const keys = boundOne(wide, 1_000);
    expect(keys.note, 'the note claims fields were replaced on a row that was discarded whole')
      .not.toMatch(/fields were replaced with a marker/);
    expect(keys.note, 'the note does not say the field names were the problem')
      .toMatch(/field names|only its size/i);
  });

  it('21 — `meta` is sacrificed before the message, and the account survives in the head', () => {
    // A fat message beside a small meta: identity is ranked last, so `meta` is cut first.
    const row = {
      timestamp: new Date().toISOString(), level: 'error', component: 'agent',
      message: `v2 agent loop failed: ${'E'.repeat(8_000)}`,
      meta: { turn: 7, exitReason: 'brake', detail: 'y'.repeat(600) },
    };
    const { kept } = boundOne(row, 2_000);
    const got = kept as Record<string, unknown>;

    expect(got.timestamp, 'the row lost its timestamp').toBeTruthy();
    expect(got.level, 'the row lost its level').toBe('error');
    // IDENTITY RANKED LAST: `meta` is the non-identity field, so it goes first.
    expect(JSON.stringify(got.meta), '`meta` rode through whole while an identity field was cut')
      .toContain(FIELD_TOO_LARGE);
    // A sacrificed message keeps its opening in front of the marker, not just a bare size.
    expect(String(got.message), 'the account of what happened is gone entirely')
      .toContain('v2 agent loop failed');
    expect(String(got.message), 'the marker naming what was cut is missing').toContain(FIELD_TOO_LARGE);
    // The budget still binds; what matters is which part of the row is cut, not whether it is.
    expect(JSON.stringify(kept, null, 2).length).toBeLessThanOrEqual(2_000);
  });

  it('22 — a one-row section is not told that something is behind it', () => {
    const FAT = { timestamp: new Date().toISOString(), level: 'info', component: 'model',
      message: 'prompt cache usage', meta: { blob: 'Z'.repeat(9_000) } };
    const one = boundOne(FAT, 1_000);
    expect(one.note, 'a section of one row claims there is more behind it')
      .not.toMatch(/Everything behind it is not included here/);
    // NEGATIVE CONTROL: with rows genuinely behind it, the sentence must still be there.
    const many = boundBundleSections({ logs: [FAT, FAT, FAT] }, { logs: 1_000 });
    expect(many.notes[0], 'the sentence went missing when it was TRUE')
      .toMatch(/Everything behind it is not included here/);
  });
});

// When the global log read fills with other agents' lines, an empty section must say so.

describe('the log slice says when the global read was full before this agent was reached', () => {
  it('23 — a saturated global read is NAMED, not left as an empty section', () => {
    base();
    // The global read fills with another agent's lines, exactly as a busy box does.
    for (let i = 1; i <= COLLECTOR_CAPS.toolCalls; i++) {
      logRows.push({ ...logEntry(i), agentId: 'another-agent-entirely' });
    }
    // This agent's own in-window lines sit BEHIND the ceiling and are never read.
    for (let i = 1; i <= 20; i++) logRows.push(logEntry(i));

    const bundle = gatherEvidence(AGENT, {}).bundle as Record<string, unknown>;
    expect((bundle.logs as unknown[]).length, 'the fixture did not actually starve the section').toBe(0);

    const notes = bundle.bounds as string[];
    const note = notes.find(n => n.startsWith('logs:'));
    expect(note, `an empty logs section said NOTHING about why; notes were ${JSON.stringify(notes)}`)
      .toBeTruthy();
    expect(note!, 'the note does not say the global log read was the limit that bit')
      .toMatch(/engine log|global|read its|before this agent/i);
    // The number that bit is named, so the reader can tell this from a quiet box.
    expect(note!, 'the note does not name the ceiling it hit')
      .toContain(String(COLLECTOR_CAPS.toolCalls));
  });

  it('24 — NEGATIVE CONTROL: an unsaturated read says nothing about saturation', () => {
    base();
    // Well under the ceiling, and all of it this agent's: nothing was missed, so nothing is said.
    for (let i = 1; i <= 5; i++) logRows.push(logEntry(i));

    const bundle = gatherEvidence(AGENT, {}).bundle as Record<string, unknown>;
    expect((bundle.logs as unknown[]).length, 'the fixture lost its own rows').toBe(5);
    const note = (bundle.bounds as string[]).find(n => n.startsWith('logs:'));
    expect(note, `a complete read claimed something was missing: ${note}`).toBeFalsy();
  });
});

// A maximal brief does fire the engine cap; what must survive the cut is the head.

describe('a brief big enough to fire the cap still cannot cost the hand-off', () => {
  it('25 — the cap FIRES on a maximal brief, and `submit` is still in the head', async () => {
    seedOversize(200);
    const id = idIn((await call({ phase: 'gather' })).content);

    // Each of the five brief fields carries 12,000 characters: the deliberate maximal brief.
    const FAT = 'The step that follows was cut off the end of a tool result. '.repeat(200).slice(0, 12_000);
    const drafted = await call({
      phase: 'draft', report_id: id, lane: 'other',
      title: FAT, what_happened: FAT, what_should_have_happened: FAT,
      why_it_went_wrong: FAT, fix_ideas: FAT,
    });
    expect(drafted.isError, drafted.content).toBe(false);

    // NON-VACUITY, AND IT IS THE POINT: the engine really does truncate this one.
    const cut = engineView('dojo_report', drafted.content);
    const tokens = Math.ceil(drafted.content.length / 4);
    expect(cut, `a ${tokens}-token draft result was NOT truncated — this clause is vacuous and the `
      + 'brief can no longer reach the cap, so the head-first property is untested')
      .not.toBe(drafted.content);

    // THE PROPERTY: what the engine left still carries the whole next step.
    expect(cut.slice(0, HEAD_CHARS), 'the submit hand-off was truncated away with the brief')
      .toContain('submit');
    expect(cut, 'the report id did not survive the cut').toContain(id);
    // And the honest state survives too, so a severed result cannot read as FINISHED.
    expect(cut.slice(0, HEAD_CHARS).toUpperCase(), 'the not-yet-filed truth was cut away')
      .toMatch(/NOT.{0,20}FILED/);
  });
});

// The margin the budgets leave is measured here in the two units their arithmetic ignores.

describe('the margin the arithmetic leaves is real, in both units it does not count', () => {
  /** The bundle's rendered size in UTF-16 code units, the unit the budgets and the engine use. */
  const renderedChars = (): number => {
    const bundle = gatherEvidence(AGENT, {}).bundle;
    return JSON.stringify(bundle, null, 2).length;
  };

  it('F7 — the bound leaves enough headroom that a scrub growing every value cannot reach the cap', () => {
    seedOversize();
    expect(rawEvidenceChars(), 'the seeded body is not over-cap, so there is no bound to measure')
      .toBeGreaterThan(CAP_CHARS);

    const chars = renderedChars();
    const slack = CAP_CHARS - chars;
    // The measured margin: `bounds.ts` claims about 20,000 characters of headroom here.
    expect(chars, `the bounded bundle is ${chars} chars, past the engine's ${CAP_CHARS}`)
      .toBeLessThan(CAP_CHARS);
    expect(slack, `only ${slack} characters of headroom below the cap — the arithmetic's "~20,000 `
      + 'to the cap" no longer holds, so the scrub growth and the tokenizer gap it covers are no '
      + 'longer covered').toBeGreaterThan(15_000);

    // The scrub's worst case: every credential hit replaced by the marker, priced against slack.
    const MARKER = '<redacted-credential:tag>';
    const worstCaseGrowth = MARKER.length * 200;   // 200 handed credential occurrences
    expect(worstCaseGrowth, 'the scrub\'s worst realistic growth now exceeds the headroom')
      .toBeLessThan(slack);
  });

  it('F6 — a CJK-heavy window still fits the engine\'s own unit, and costs more REAL tokens', () => {
    // The same fixture in a script where one code unit is three UTF-8 bytes; invented text.
    base();
    const CJK = '構成要素の記録が一行ごとに積み上がっていく様子を観察する';
    for (let i = 1; i <= 200; i++) {
      logRows.push({
        timestamp: new Date().toISOString(), level: 'info', component: 'model',
        message: CJK.repeat(4), agentId: AGENT,
        meta: { note: `${i} ` + CJK.repeat(8) },
      });
    }

    const chars = renderedChars();
    // The budgets and the engine's cap count the same unit, so the bound still binds.
    expect(chars, `a CJK window rendered ${chars} code units, past the engine's ${CAP_CHARS}`)
      .toBeLessThan(CAP_CHARS);

    // Non-vacuity: the fixture really is CJK and really did reach the bundle.
    const bundle = gatherEvidence(AGENT, {}).bundle as Record<string, unknown>;
    expect(JSON.stringify(bundle.logs), 'the CJK rows never reached the logs section')
      .toContain('構成要素');

    // The gap measured: the same text costs far more UTF-8 bytes than code units.
    const bytes = Buffer.byteLength(JSON.stringify(bundle, null, 2), 'utf8');
    expect(bytes, 'a CJK document no longer costs more bytes than code units, so either the '
      + 'fixture stopped being CJK or the renderer stopped carrying it').toBeGreaterThan(chars);
    const inflation = bytes / chars;
    expect(inflation, `CJK inflation measured ${inflation.toFixed(2)}x — the arithmetic's note `
      + 'assumes this is well above 1, and the slack asserted above is what pays for it')
      .toBeGreaterThan(1.3);

    // Priced at bytes, a deliberate over-estimate of a tokenizer's charge, it still fits.
    expect(bytes, `priced in UTF-8 bytes the CJK window costs ${bytes}, past the ${CAP_CHARS} `
      + 'budget: the margin no longer covers the unit the arithmetic does not count')
      .toBeLessThan(CAP_CHARS);
  });
});
