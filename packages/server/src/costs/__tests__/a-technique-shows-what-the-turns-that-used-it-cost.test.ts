// A technique's usage route says what the turns that used it cost in the last 30 days.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { recordCost } from '../tracker.js';
import { recordTechniqueUse } from '../../techniques/store.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { techniquesRouter } from '../../gateway/routes/techniques.js';

const AGENT = 'primary';

beforeEach(async () => {
  await w.freshWorld();
  const d = w.world.db!;
  d.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('lp', 'Provider', 'openai', 'none')`).run();
  d.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, input_cost_per_m, output_cost_per_m) VALUES ('paid', 'lp', 'Paid', 'paid-1', 3, 15)`).run();
  for (const id of ['t1', 't2']) d.prepare(`INSERT INTO techniques (id, name, state, directory_path, published_at) VALUES (?, ?, 'published', ?, '2020-01-01 00:00:00')`).run(id, id, `/tmp/${id}`);
});
afterEach(() => { endTurnContext(AGENT); });

/** Turn `turn` of the agent: one model call billed at `usd`, and a use of each of `techniques`. */
function turn(n: number, usd: number, techniques: string[]): void {
  openTurnContext(AGENT).turnNumber = n;
  recordCost({ agentId: AGENT, modelId: 'paid', providerId: 'lp', inputTokens: 10, outputTokens: 10, costUsd: usd });
  recordTechniqueUse(techniques, AGENT);
  endTurnContext(AGENT);
}
async function usage(id: string): Promise<{ uses: unknown[]; spentUsd30d: number }> {
  const body = await (await techniquesRouter.request(`/${id}/usage`)).json() as { ok: boolean; data: { uses: unknown[]; spentUsd30d: number } };
  expect(body.ok).toBe(true);
  return body.data;
}

describe('a technique shows what the turns that used it cost', () => {
  it('sums only the turns that used it', async () => {
    turn(1, 0.25, ['t1']);
    turn(2, 0.5, ['t1']);
    turn(3, 4, []);
    expect((await usage('t1')).spentUsd30d).toBeCloseTo(0.75);
  });

  it('leaves out a cost older than 30 days', async () => {
    turn(1, 0.25, ['t1']);
    w.world.db!.prepare("UPDATE cost_records SET created_at = datetime('now', '-31 days')").run();
    turn(2, 0.5, ['t1']);
    expect((await usage('t1')).spentUsd30d).toBeCloseTo(0.5);
  });

  it('a technique never used reports 0, and its uses are the usage rows', async () => {
    turn(1, 0.25, ['t1']);
    const unused = await usage('t2');
    expect(unused).toEqual({ uses: [], spentUsd30d: 0 });
    expect((await usage('t1')).uses).toHaveLength(1);
  });
});
