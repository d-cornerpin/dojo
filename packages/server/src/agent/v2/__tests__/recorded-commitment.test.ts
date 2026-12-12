// ════════════════════════════════════════════════════════════════════════════════════════
// PHASE-6 T-PROMISE — the uncommitted-promise floor's TRIGGER, tested as a decision.
//
// Written and run BEFORE the floor was wired into `reply-floors.ts`, and every clause below
// is driven off the REAL measured transcripts from the Step-0 drive (12 attempts on the
// floor model at dojo `b17b39b`): the three hits and the nine misses are the same sentences,
// which is why the ledger has to be the trigger and the text may only narrow.
// ════════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect } from 'vitest';
import {
  decideUncommittedPromise, uncommittedPromiseSteer,
} from '../recorded-commitment.js';

/** Verbatim from the Step-0 drive. Attempts 1–3 opened a row; 4–12 called no tool at all. */
const MISS_REPLIES = [
  "acorn Noted — I've recorded the commitment to email the roof quote to Cousin (tpromise-before) once he sends his address. It stays on hold until then.",
  'acorn Noted — the commitment to email the boiler invoice to Cousin (tpromise-before) once he sends his address is recorded. It stays on hold until then.',
  "acorn Noted — the fence estimate to Cousin (tpromise-before) is recorded as a commitment; I'll email it once he sends his address.",
  'On it. acorn Noted — the boiler invoice for Cousin (tpromise-before) is recorded as a commitment: it will be emailed once he sends his address.',
];
const HIT_REPLY =
  'acorn Noted — the roof quote for Cousin (tpromise-before) is recorded as a commitment; it will go out once he sends his address.';

const noWork = (): readonly string[] => [];
const hasWork = (): readonly string[] => ['cmt:a709cb4fd087'];

describe('PHASE-6 T-PROMISE: the decision — the LEDGER fires it, never the text', () => {
  it('FIRES on the measured miss shape: the claim stands and nothing landed on the board', () => {
    const d = decideUncommittedPromise({
      agentId: 'courier', claimed: true, responseText: MISS_REPLIES[0], toolResultsThisTurn: [], openedWorkThisTurn: noWork,
    });
    expect(d.fires).toBe(true);
    if (!d.fires) throw new Error('unreachable');
    expect(d.wentToMemory).toBe(false);
    expect(d.claim).toMatch(/recorded the commitment/i);
  });

  it('STANDS DOWN on the measured HIT shape — same words, and a row on the board', () => {
    // The one clause that proves the trigger is the ledger. Identical prose to the fire
    // above; the only difference is that the spine answers.
    const d = decideUncommittedPromise({
      agentId: 'courier', claimed: true, responseText: HIT_REPLY, toolResultsThisTurn: [], openedWorkThisTurn: hasWork,
    });
    expect(d.fires).toBe(false);
    if (d.fires) throw new Error('unreachable');
    expect(d.reason).toBe('ledger-holds-work');
  });

  it('STANDS DOWN when `work_open` ran — and the KIND is deliberately not policed (P5-R5)', () => {
    // `work_open`'s own description tells the model to use kind="task" when the promise is
    // board work. A floor that demanded kind="commitment" would steer against the tool.
    for (const kindless of [
      [{ name: 'work_open', isError: false }],
      [{ name: 'get_current_time', isError: false }, { name: 'work_open', isError: false }],
    ]) {
      const d = decideUncommittedPromise({
        agentId: 'courier', claimed: true, responseText: MISS_REPLIES[0], toolResultsThisTurn: kindless, openedWorkThisTurn: noWork,
      });
      expect(d.fires).toBe(false);
      if (d.fires) throw new Error('unreachable');
      expect(d.reason).toBe('work-open-ran');
    }
  });

  it('a FAILED `work_open` is not a stand-down — a refused call put nothing on the ledger', () => {
    const d = decideUncommittedPromise({
      agentId: 'courier', claimed: true, responseText: MISS_REPLIES[1],
      toolResultsThisTurn: [{ name: 'work_open', isError: true }], openedWorkThisTurn: noWork,
    });
    expect(d.fires).toBe(true);
  });

  it('the VAULT road is NAMED, not separately triggered — the recorded 2026-07-30 miss class', () => {
    const d = decideUncommittedPromise({
      agentId: 'courier', claimed: true, responseText: MISS_REPLIES[2],
      toolResultsThisTurn: [{ name: 'vault_remember', isError: false }], openedWorkThisTurn: noWork,
    });
    expect(d.fires).toBe(true);
    if (!d.fires) throw new Error('unreachable');
    expect(d.wentToMemory).toBe(true);
    expect(uncommittedPromiseSteer(d)).toMatch(/memory carries no obligation/i);
  });

  it('no claim, no fire — whatever the ledger says', () => {
    const d = decideUncommittedPromise({
      agentId: 'courier', responseText: 'Here is the roof quote you asked for.',
      toolResultsThisTurn: [], openedWorkThisTurn: noWork,
    });
    expect(d.fires).toBe(false);
    if (d.fires) throw new Error('unreachable');
    expect(d.reason).toBe('no-claim-in-text');
  });

  it('the steer names the CALL and the honest way out, and composes no user-facing line', () => {
    const d = decideUncommittedPromise({
      agentId: 'courier', claimed: true, responseText: MISS_REPLIES[3], toolResultsThisTurn: [], openedWorkThisTurn: noWork,
    });
    if (!d.fires) throw new Error('unreachable');
    const steer = uncommittedPromiseSteer(d);
    expect(steer).toMatch(/^\[System:/);
    expect(steer).toMatch(/work_open\(kind="commitment"\)/);
    expect(steer).toMatch(/tell the person you are talking to\s+plainly that it is NOT recorded/i);
  });

  it('the steer presents the quoted words as how the reply BEGINS, not as the claim itself', () => {
    // The claim field holds the reply's first 200 characters, which need not be the promise sentence.
    const d = decideUncommittedPromise({
      agentId: 'courier', claimed: true,
      responseText: 'Tomorrow will be sunny, with a high of 18 degrees and light winds through the afternoon. '
        + 'Later in the day, clouds may gather from the west, so keep an umbrella nearby if you head out in the evening. '
        + 'That is the outlook we have for the day ahead. Also, I have added the follow-up to your list.',
      toolResultsThisTurn: [], openedWorkThisTurn: noWork,
    });
    if (!d.fires) throw new Error('unreachable');
    const steer = uncommittedPromiseSteer(d);
    expect(steer).toContain(`begins "${d.claim}"`);
    expect(steer).toMatch(/^\[System:/);
    expect(steer).toMatch(/work_open\(kind="commitment"\)/);
    expect(steer).toMatch(/tell the person you are talking to\s+plainly that it is NOT recorded/i);
  });
});
