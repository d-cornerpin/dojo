// A choice question whose options run together in one sentence is held once and told the rule: written
// again as it is, the reply goes out. A spoken turn says its options aloud, so it is never held.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kit = { db: null as unknown };
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), insertMessageIfAbsent: vi.fn(), insertEngineEventIfAbsent: vi.fn(),
}));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'away' }));
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => kit.db }));

import { endTurn, fakeDb, modelSays, steered } from './post-call-kit.js';

const QUESTION = 'Which day works: Monday, Tuesday, or Wednesday?';

const inlineSteers = (out: Awaited<ReturnType<typeof endTurn>>): string[] =>
  out.state.steerQueue.fired.filter((e) => e.floor === 'inline-choices').map((e) => e.content);

beforeEach(() => { kit.db = fakeDb; modelSays(null); });

describe('an inline choice is sent back once to be numbered', () => {
  it('an inline choice question on the owner dashboard turn is held, and the steer carries the sentence and the rule', async () => {
    const out = await endTurn(QUESTION);
    expect(out.directive).toBe('continue');
    expect(inlineSteers(out)).toHaveLength(1);
    expect(inlineSteers(out)[0]).toContain('Monday, Tuesday, or Wednesday?');
    expect(inlineSteers(out)[0]).toContain('number the choices');
  });

  it('the same question offered as a numbered list goes', async () => {
    const out = await endTurn('Which day works?\n1. Monday (recommended)\n2. Tuesday\nAny other answer is fine.');
    expect(steered(out)).not.toContain('inline-choices');
  });

  it('the same question on a voice turn goes: a spoken turn says its options aloud', async () => {
    const out = await endTurn(QUESTION, [], undefined, {}, { latestUserSource: 'voice' });
    expect(steered(out)).not.toContain('inline-choices');
  });

  it('the same question on a phone turn goes', async () => {
    const out = await endTurn(QUESTION, [], undefined, {}, { inboundChannel: 'phone' });
    expect(steered(out)).not.toContain('inline-choices');
  });

  it('a sentence that lists options without asking goes', async () => {
    const out = await endTurn('I packed bread, milk, or juice.');
    expect(steered(out)).not.toContain('inline-choices');
  });
});
