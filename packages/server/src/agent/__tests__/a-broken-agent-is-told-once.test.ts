// A provider that refuses the agent in a way only the owner can fix (out of credit, a dead key,
// access denied, no network) is told to the owner at once, and once per incident.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../home.js', async () => (await import('./helpers/recovery-door.js')).homeMock('dojo-t143-broken'));
vi.mock('../../db/connection.js', async () => (await import('./helpers/recovery-door.js')).connectionMock('dojo-t143-broken'));
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/recovery-door.js')).wsMock());
vi.mock('../../agent/runtime.js', async () => (await import('./helpers/recovery-door.js')).runtimeMock());
vi.mock('../../agent/a2a-transport.js', async () => (await import('./helpers/recovery-door.js')).a2aTransportMock());
vi.mock('node:child_process', async (orig) => (await import('./helpers/recovery-door.js')).childProcessMock(await orig()));
vi.mock('../../services/imessage-run.js', async (orig) => (await import('./helpers/recovery-door.js')).imessageRunMock(await orig()));

import { broadcasts, db, openRecoveryDb, closeRecoveryDb, transport } from './helpers/recovery-door.js';

// Each clause boots the real module graph and runs the full migration chain; an import cost, not
// a timing assertion. Nothing here measures time.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });
import { recoverFromError } from '../v2/recovery.js';
import { initState } from '../v2/state.js';
import { AgentError, clearErrors } from '../errors.js';
import { onAgentInjured } from '../../healer/injury-recovery.js';
import { configRouter } from '../../gateway/routes/config.js';
import { classifyProviderErrorText } from '../provider-error.js';

const OWNER = 'owner@example.test';

beforeEach(async () => {
  await openRecoveryDb('dojo-t143-broken');
  db().prepare("INSERT INTO agents (id, name, status, model_id) VALUES ('helper', 'Helper', 'working', 'm-a')").run();
});

afterEach(() => { closeRecoveryDb(); });

/** The owner's texts on the ledger, once every send in flight has ended (a send is recorded when it ends). */
const ownerTexts = async (): Promise<number> => {
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  return (db().prepare(
    "SELECT COUNT(*) AS n FROM deliveries WHERE agent_id = 'platform' AND tool = 'alert' AND recipient_id = ?",
  ).get(OWNER) as { n: number }).n;
};
/** The phone sends (the bridge's own `--check-imsg` probe is not a send). */
const sent = (): string[] => transport.filter((t) => t.includes('"send"'));
const cards = (): string[] => broadcasts
  .filter((b) => b.type === 'chat:error' && b.agentId === 'platform' && b.severity !== 'info')
  .map((b) => String(b.error));

/** One failed model call, as the model layer raises it, handed to the real recovery cascade. */
async function failedCall(providerWords: string, turnNumber = 1): Promise<void> {
  db().prepare("UPDATE agents SET status = 'working' WHERE id = 'helper'").run();
  const state = initState({
    agentId: 'helper', contextWindow: 128_000, isAutoRouted: false, configuredModelId: 'm-a',
    turnNumber,
    lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: null, inboundContext: null,
  });
  const err = new AgentError(providerWords, 'helper', {
    code: 'MODEL_CALL_FAILED', provider: classifyProviderErrorText(providerWords),
  });
  await recoverFromError(state, err, { isUserFacingTurn: false });
}

describe('BROKEN: a provider refuses the agent in a way only the owner can fix', () => {
  it('out of credit (402): the owner gets ONE text and ONE card, naming the agent', async () => {
    await failedCall('API error 402: {"error":{"message":"Insufficient Balance"}}');
    // Precondition: this IS the platform's Tier D lock, not some other path.
    expect((db().prepare("SELECT status, last_error FROM agents WHERE id = 'helper'").get() as { status: string; last_error: string }).last_error)
      .toMatch(/^\[quota_exhausted\]/);
    expect(await ownerTexts()).toBe(1);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toContain('Helper');
    expect(cards()).toHaveLength(1);
  });

  it('the Healer on the same dead key (401): its card says to check the key, never to press Reset', () => {
    db().prepare("INSERT INTO agents (id, name, status, model_id) VALUES ('mender', 'Mender', 'error', 'm-a')").run();
    db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_agent_id', 'mender')").run();
    onAgentInjured('mender', '[auth_invalid] the key was refused');
    const card = broadcasts.filter((b) => b.type === 'chat:error' && b.agentId === 'mender').map((b) => String(b.error)).join(' ');
    expect(card).toMatch(/key/i);
    expect(card).not.toMatch(/Reset/);
  });

  it('a key that stopped working (401): the owner gets ONE text naming the agent', async () => {
    await failedCall('API error 401: {"error":{"message":"invalid x-api-key"}}');
    expect((db().prepare("SELECT last_error FROM agents WHERE id = 'helper'").get() as { last_error: string }).last_error)
      .toMatch(/^\[auth_invalid\]/);
    expect(await ownerTexts()).toBe(1);
    expect(sent()[0]).toContain('Helper');
  });
});

const ends = (): string[] => broadcasts
  .filter((b) => b.type === 'chat:error' && b.agentId === 'platform' && b.severity === 'info')
  .map((b) => String(b.error));
const cardsOnLoad = async (): Promise<string[]> =>
  ((await (await configRouter.request('/owner-notices')).json()) as { data: Array<{ words: string }> }).data.map((c) => c.words);
const OUT_OF_CREDIT = 'API error 402: {"error":{"message":"Insufficient Balance"}}';

describe('BROKEN: once per incident, and the incident ends on healthy work', () => {
  it('the agent re-woken and refused again (the t136 shape: five Tier D locks) is still ONE text; the Healer\'s "stuck" text does not stack on it', async () => {
    for (let i = 1; i <= 5; i++) await failedCall(OUT_OF_CREDIT, i);
    expect(await ownerTexts()).toBe(1);
    // Recovery attempts at their maximum: the Healer's own "stuck" text would fire here.
    db().prepare("UPDATE agents SET recovery_attempts = 3 WHERE id = 'helper'").run();
    onAgentInjured('helper', '[quota_exhausted] Cloud Provider has hit its quota for the day.');
    expect(await ownerTexts()).toBe(1);
  });

  it('a restart replays the injury from the row (rehydrate) and does not text again; the card is there on load', async () => {
    await failedCall(OUT_OF_CREDIT);
    const words = JSON.parse((db().prepare("SELECT broken_notice AS n FROM agents WHERE id = 'helper'").get() as { n: string }).n).words as string;
    const lastError = (db().prepare("SELECT last_error FROM agents WHERE id = 'helper'").get() as { last_error: string }).last_error;
    onAgentInjured('helper', lastError); // what `rehydrateInjuredAgents` does on boot
    expect(await ownerTexts()).toBe(1);
    expect(await cardsOnLoad()).toContain(words);
  });

  it('dismissed, it stays dismissed for this incident; the next healthy turn ends it; a NEW incident is told again', async () => {
    await failedCall(OUT_OF_CREDIT);
    const words = JSON.parse((db().prepare("SELECT broken_notice AS n FROM agents WHERE id = 'helper'").get() as { n: string }).n).words as string;
    const res = await configRouter.request('/owner-notices/dismiss', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cardKey: 'broken:helper' }),
    });
    expect(((await res.json()) as { data: { dismissed: number } }).data.dismissed).toBe(1);
    expect(await cardsOnLoad()).not.toContain(words);
    await failedCall(OUT_OF_CREDIT, 2);
    expect(await ownerTexts()).toBe(1);
    // The owner tops up; the agent's next turn works (the clean-turn signal).
    clearErrors('helper');
    expect(ends()).toContain(words);
    expect((db().prepare("SELECT broken_notice AS n FROM agents WHERE id = 'helper'").get() as { n: string | null }).n).toBeNull();
    // Out of credit again, later: a new incident.
    await failedCall(OUT_OF_CREDIT, 3);
    expect(await ownerTexts()).toBe(2);
  });

  it('an ordinary, unclassified failure is NOT broken: no text (the Healer owns it, as before)', async () => {
    await failedCall('fetch failed: ECONNRESET');
    expect(await ownerTexts()).toBe(0);
  });
});
