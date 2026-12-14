// A reply that claims a promise was recorded is steered only when no work landed on the board this turn.
// The steer names the call to make.
import { describe, it, expect } from 'vitest';
import {
  decideUncommittedPromise, uncommittedPromiseSteer,
} from '../recorded-commitment.js';

const MISS_REPLIES = [
  "acorn Noted: I've recorded the commitment to email the roof quote to Cousin (tpromise-before) once he sends his address. It stays on hold until then.",
  'acorn Noted: the commitment to email the boiler invoice to Cousin (tpromise-before) once he sends his address is recorded. It stays on hold until then.',
  "acorn Noted: the fence estimate to Cousin (tpromise-before) is recorded as a commitment; I'll email it once he sends his address.",
  'On it. acorn Noted: the boiler invoice for Cousin (tpromise-before) is recorded as a commitment: it will be emailed once he sends his address.',
];
const HIT_REPLY =
  'acorn Noted: the roof quote for Cousin (tpromise-before) is recorded as a commitment; it will go out once he sends his address.';

const noWork = (): readonly string[] => [];
const hasWork = (): readonly string[] => ['cmt:a709cb4fd087'];

describe('the uncommitted-promise decision: the ledger fires it, never the text', () => {
  it('fires when the claim stands and nothing landed on the board', () => {
    const d = decideUncommittedPromise({
      agentId: 'courier', claimed: true, responseText: MISS_REPLIES[0], toolResultsThisTurn: [], openedWorkThisTurn: noWork,
    });
    expect(d.fires).toBe(true);
    if (!d.fires) throw new Error('unreachable');
    expect(d.wentToMemory).toBe(false);
    expect(d.claim).toMatch(/recorded the commitment/i);
  });

  it('stands down on the same words when a row is on the board', () => {
    // Identical reply text to the case above; the only difference is that the ledger holds a row.
    const d = decideUncommittedPromise({
      agentId: 'courier', claimed: true, responseText: HIT_REPLY, toolResultsThisTurn: [], openedWorkThisTurn: hasWork,
    });
    expect(d.fires).toBe(false);
    if (d.fires) throw new Error('unreachable');
    expect(d.reason).toBe('ledger-holds-work');
  });

  it('stands down when `work_open` ran, whatever kind it used', () => {
    // The kind is not policed: `work_open` directs board work to kind="task" itself,
    // and a floor demanding kind="commitment" would steer against the tool.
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

  it('a failed `work_open` is not a stand-down: a refused call put nothing on the ledger', () => {
    const d = decideUncommittedPromise({
      agentId: 'courier', claimed: true, responseText: MISS_REPLIES[1],
      toolResultsThisTurn: [{ name: 'work_open', isError: true }], openedWorkThisTurn: noWork,
    });
    expect(d.fires).toBe(true);
  });

  it('the vault road is named, not separately triggered', () => {
    const d = decideUncommittedPromise({
      agentId: 'courier', claimed: true, responseText: MISS_REPLIES[2],
      toolResultsThisTurn: [{ name: 'vault_remember', isError: false }], openedWorkThisTurn: noWork,
    });
    expect(d.fires).toBe(true);
    if (!d.fires) throw new Error('unreachable');
    expect(d.wentToMemory).toBe(true);
    expect(uncommittedPromiseSteer(d)).toMatch(/memory carries no obligation/i);
  });

  it('no claim, no fire, whatever the ledger says', () => {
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
