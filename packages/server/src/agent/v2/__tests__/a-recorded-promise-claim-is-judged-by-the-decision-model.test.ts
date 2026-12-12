// Whether a reply says a promise was recorded is the decision model's verdict; the work ledger then decides.
// Yes with nothing on the ledger steers once; yes with work opened, an unsure model, or a no never steer.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kit = { db: null as unknown };
vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), insertMessageIfAbsent: vi.fn(), insertEngineEventIfAbsent: vi.fn(),
}));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'away' }));
vi.mock('../../../db/connection.js', () => ({ getDb: () => kit.db }));

import { endTurn, fakeDb, modelSays, steered } from '../steps/post-call-classify/__tests__/post-call-kit.js';

const CLAIM = "I've added the follow-up to your list.";
/** How many times the floor steered on this ending reply, after the turn's earlier tool results. */
const fired = async (reply: string, toolResults: Parameters<typeof endTurn>[1] = []): Promise<number> =>
  steered(await endTurn(reply, toolResults)).filter((f) => f === 'uncommitted-promise').length;

beforeEach(() => { kit.db = fakeDb; });

describe('a recorded-promise claim is judged by the decision model', () => {
  it('yes, and nothing on the ledger from this turn: steered once', async () => {
    modelSays({ claims_promise_recorded: true });
    expect(await fired(CLAIM)).toBe(1);
  });

  it('yes, and the turn opened work: not steered', async () => {
    modelSays({ claims_promise_recorded: true });
    expect(await fired(CLAIM, [{ name: 'work_open' }])).toBe(0);
  });

  it('the decision model is unsure: not steered', async () => {
    modelSays({});
    expect(await fired(CLAIM)).toBe(0);
  });

  it('a calendar entry the model says is no recorded promise: not steered', async () => {
    modelSays({ claims_promise_recorded: false });
    expect(await fired('I added it to your calendar.')).toBe(0);
  });
});
