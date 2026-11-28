// repairAssembly reads both lane tables: post-budget and tail lane ids survive an over-budget repair,
// undeclared ids refuse, and a runtime census pins the declared lanes to the prompt registry.
import { describe, it, expect, vi } from 'vitest';
import {
  repairAssembly,
  AssemblyValidationError,
  type ValidatedMessage,
} from '../assembly-validation.js';
import { LANE_PRIORITY, POST_BUDGET_LANES, POST_BUDGET_ENTRY_LANE, isProtectedLaneId } from '../lanes.js';
import { tagMessageLane, collectMessageLaneIds } from '../message-lane-tag.js';
import { getMessageEntries } from '../../prompt/registry/registry.js';
import '../../prompt/registry/entries.js';
import { FXID } from '../../../../../deploy/checks/fixture-vocabulary.mjs';

// The census clause imports the prompt registry, which under load can exceed vitest's default.
vi.setConfig({ testTimeout: 30_000 });

const user = (c: string): ValidatedMessage => ({ role: 'user', content: c });
const asst = (c: string): ValidatedMessage => ({ role: 'assistant', content: c });

const overBudget = (tailId: string): ValidatedMessage[] => [
  tagMessageLane(user('briefing '.repeat(2_000)), 'lane.briefing'),
  tagMessageLane(asst('understood'), 'lane.fresh-tail'),
  tagMessageLane(user('the live question'), 'lane.fresh-tail'),
  tagMessageLane(user('CURRENT TIME: 2026-08-04T20:00:00Z'), tailId),
];

const repair = (messages: ValidatedMessage[], budgetTokens = 500) =>
  repairAssembly(messages, { budgetTokens, laneIds: collectMessageLaneIds(messages), agentId: FXID.n4 });

describe('the priority repair recognises post-budget lanes instead of refusing', () => {
  it('C10.1 an over-budget assembly carrying a loop-tail entry id REPAIRS (it used to refuse)', () => {
    const r = repair(overBudget('msg.current-time'));
    expect(r.droppedLaneIds).toContain('lane.briefing');
    expect(r.after.ok).toBe(true);
  });

  it('C10.2 the tail-append SURVIVES the repair — it is the newest content, never the first casualty', () => {
    const r = repair(overBudget('msg.turn-context'));
    const kept = r.messages.map((m) => String(m.content));
    expect(kept.some((c) => c.startsWith('CURRENT TIME:'))).toBe(true);
    expect(r.droppedLaneIds).not.toContain('msg.turn-context');
  });

  it('C10.3 the same holds for the engine-side injections and for `lane.deliveries`', () => {
    for (const id of ['engine.open-work', 'engine.recent-outbound', 'engine.recently-answered',
      // report-state rides the tail too: a withdrawn card's true state is the correction the model needs.
      'engine.report-state', 'msg.deliveries']) {
      const r = repair(overBudget(id));
      expect(r.after.ok, `${id} should repair`).toBe(true);
      expect(r.droppedLaneIds, `${id} must not be dropped`).not.toContain(id);
    }
  });

  it('C10.4 and for every lane the post-budget table declares, plus the PM tail', () => {
    for (const id of [...POST_BUDGET_LANES.map((l) => l.id), 'lane.pm-tail']) {
      const r = repair(overBudget(id));
      expect(r.after.ok, `${id} should repair`).toBe(true);
      expect(r.droppedLaneIds, `${id} must not be dropped`).not.toContain(id);
    }
  });

  it('C10.5 NEGATIVE CONTROL: a genuinely undeclared id still refuses, by name', () => {
    let msg = '';
    try {
      repair(overBudget('lane.invented-by-nobody'));
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('no lane table declares');
    expect(msg).toContain('lane.invented-by-nobody');
  });

  it('C11 protection did NOT become warn-and-send: protected content that will not fit still THROWS', () => {
    const messages: ValidatedMessage[] = [
      tagMessageLane(user('briefing '.repeat(200)), 'lane.briefing'),
      tagMessageLane(user('turn context '.repeat(4_000)), 'msg.turn-context'),
    ];
    expect(() => repair(messages, 500)).toThrow(AssemblyValidationError);
    try {
      repair(messages, 500);
    } catch (e) {
      expect((e as Error).message).toContain('STILL over budget');
      expect((e as Error).message).toContain('lane.briefing');
    }
  });

  it('a lane id is EITHER an allocator lane OR protected, never both', () => {
    for (const id of Object.keys(LANE_PRIORITY)) expect(isProtectedLaneId(id), id).toBe(false);
    for (const id of Object.keys(POST_BUDGET_ENTRY_LANE)) expect(LANE_PRIORITY[id], id).toBeUndefined();
    for (const l of POST_BUDGET_LANES) expect(LANE_PRIORITY[l.id], l.id).toBeUndefined();
  });
});

describe('THE CENSUS — the declared membership cannot drift from what actually injects', () => {
  it('every REGISTERED message entry is declared post-budget, and every declared `msg.` key is registered', async () => {
    const registered = getMessageEntries().map((e) => e.id).sort();
    const declared = Object.keys(POST_BUDGET_ENTRY_LANE).filter((k) => k.startsWith('msg.')).sort();
    expect(registered.length).toBeGreaterThan(0);
    expect(declared).toEqual(registered);
  });

  it('every entry maps to a lane the post-budget table actually declares', () => {
    const postBudgetIds = new Set(POST_BUDGET_LANES.map((l) => l.id));
    for (const [entry, lane] of Object.entries(POST_BUDGET_ENTRY_LANE)) {
      expect(postBudgetIds.has(lane), `${entry} -> ${lane}`).toBe(true);
    }
  });
});
