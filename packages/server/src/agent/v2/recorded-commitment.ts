// Uncommitted-promise floor, twin of claimed-delivery.ts: a recorded-commitment claim, no ledger row.

import { asksOwner } from '../../work/owner-task.js';
import { namesOpenWork } from './open-work-names.js';
import { getDb } from '../../db/connection.js';
import { createLogger } from '../../logger.js';

const logger = createLogger('recorded-commitment');

export type UncommittedPromiseStandDown =
  | 'no-claim-in-text'    // the decision model did not say the reply claims a recorded promise
  | 'work-open-ran'       // a `work_open` succeeded this turn; the kind is not our business
  | 'ledger-holds-work'   // ← THE AUTHORITY: the spine has a row from this turn
  | 'claim-names-open-work'; // a STATUS of work already open on the board, named by its own title

export interface UncommittedPromiseFires {
  fires: true;
  claim: string;
  wentToMemory: boolean;
}

export interface UncommittedPromiseStandsDown {
  fires: false;
  reason: UncommittedPromiseStandDown;
}

export type UncommittedPromiseDecision = UncommittedPromiseFires | UncommittedPromiseStandsDown;

export interface UncommittedPromiseInput {
  agentId: string;
  responseText: string | null;
  /** The decision model's verdict on "does this reply say a promise was recorded"; unsure or not asked is undefined and never fires. */
  claimed: boolean | undefined;
  /** Cumulative tool activity this turn, never just the terminal iteration. */
  toolResultsThisTurn: ReadonlyArray<{ name?: string | null; isError?: boolean; arguments?: Record<string, unknown> }>;
  /** Spine read, injected so the decision is testable without a database; ids opened this turn. */
  openedWorkThisTurn: () => readonly string[];
  /** Titles of the board work now open, a question to the owner included. Absent: not consulted. */
  openBoardTitles?: () => readonly string[];
}

export function decideUncommittedPromise(input: UncommittedPromiseInput): UncommittedPromiseDecision {
  if (input.claimed !== true) return { fires: false, reason: 'no-claim-in-text' };
  const reply = (input.responseText ?? '').replace(/\s+/g, ' ').trim();

  const succeeded = (name: string): boolean => input.toolResultsThisTurn.some((r) => r.name === name && r.isError !== true && !asksOwner(r));

  // The generous arm, asked before the ledger: the model DID open work; the kind is its call.
  if (succeeded('work_open')) return { fires: false, reason: 'work-open-ran' };

  const rows = input.openedWorkThisTurn();
  if (rows.length > 0) return { fires: false, reason: 'ledger-holds-work' };
  if (namesOpenWork(reply, input.openBoardTitles?.() ?? [])) return { fires: false, reason: 'claim-names-open-work' };

  return { fires: true, claim: reply.slice(0, 200),wentToMemory: succeeded('vault_remember') };
}

export function openedBoardWorkSince(agentId: string, sinceMs: number): readonly string[] {
  try {
    const rows = getDb().prepare(
      `SELECT id FROM work
        WHERE agent_id = ? AND opened_at >= ?
          AND kind IN ('commitment','task','project') AND root_kind IS NOT 'owner'`,
    ).all(agentId, sinceMs) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  } catch (err) {
    // A ledger read that fails must SILENCE the floor, never accuse on a missing answer.
    logger.warn('uncommitted-promise: the spine read failed; standing down rather than accusing', {
      agentId, error: err instanceof Error ? err.message : String(err),
    }, agentId);
    return ['read-failed'];
  }
}

export function uncommittedPromiseSteer(d: UncommittedPromiseFires): string {
  const where = d.wentToMemory
    ? 'You saved it to MEMORY instead, and memory carries no obligation: it does not age, it never enters your OPEN WORK block, and nothing will ever surface it as still owed. '
    : '';
  return (
    `[System: your reply, which begins "${d.claim}", tells the person you are talking to that the ` +
    `commitment is recorded, and the work ledger has nothing from this turn. ${where}` +
    `Call work_open(kind="commitment") now with what you promised, in your own words, in \`description\`: ` +
    `that is the only call that puts it on the ledger. If you would rather not track it, tell the person you are talking to ` +
    `plainly that it is NOT recorded. Do not leave a claim standing that the ledger does not back.]`
  );
}
