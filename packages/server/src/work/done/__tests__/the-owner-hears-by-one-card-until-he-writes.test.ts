// The owner hears about a stuck task by one dashboard card (what is stuck, since when, what was tried), never a text:
// no sooner than 15 minutes after the hand-in. The card takes new words in place; one he dismissed comes back only
// after he has written to one of his agents since. The card is the ask his own words may then decide by.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async () => (await import('./helpers/ladder-world.js')).wsMock());
vi.mock('../../../agent/runtime.js', async () => (await import('./helpers/ladder-world.js')).runtimeMock());
vi.mock('../../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => ({ ...(await orig<object>()), sendAlert: (await import('./helpers/ladder-world.js')).texts }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { decide } from '../decide.js';
import { runLadder } from '../ladder.js';
import { runPMReview } from '../../../tracker/pm-agent.js';
import { standingOwnerNotices, sweepOwnerNotices } from '../../../healer/owner-notice-kinds.js';
import { dismissOwnerNotice, TOLD, DISMISSED } from '../../../healer/owner-notices.js';
import { freshBoard, handedIn, eventCount, stateOf, ownerSays, relayAnswering, PM, MAIN, TASK } from './helpers/decision-world.js';
import { cards, texts, pmCanRun, resetLadderWorld, anchorBack, MIN } from './helpers/ladder-world.js';
import { doneDb } from './helpers/done-db.js';

const DAY = 24 * 60 * MIN;
const stallCards = (): typeof cards => cards.filter((c) => c.cardKey === `stall:${TASK}`);
const noticeRows = (): number => (doneDb().prepare('SELECT COUNT(*) AS n FROM healer_state WHERE key = ? AND scope IN (?, ?)').get(`stall:${TASK}`, TOLD, DISMISSED) as { n: number }).n;
const standing = (): string[] => standingOwnerNotices().map((c) => c.cardKey);

beforeEach(async () => {
  resetLadderWorld();
  freshBoard(MAIN); pmCanRun(PM); anchorBack(2 * 60 * MIN);
  await handedIn(MAIN);
  await runPMReview();
  await runPMReview();
});

describe('the owner hears by one card until he writes', () => {
  it('no card before 15 minutes after the hand-in, then exactly one, however often the ladder looks', async () => {
    await runLadder(Date.now() + 10 * MIN);
    expect(stallCards()).toEqual([]);
    await runLadder(Date.now() + 16 * MIN);
    await runLadder(Date.now() + 20 * MIN);
    await runLadder(Date.now() + 60 * MIN);
    expect(stallCards()).toHaveLength(1);
    expect(stallCards()[0].error).toMatch(/^"Write the report" has been handed in and waiting for a decision since .+\. Tried: a project manager review with no verdict \(2 times\)\./);
    expect(eventCount('validation_escalated')).toBe(1);
  });

  it('a card he dismissed stays closed until he has written since', async () => {
    await runLadder(Date.now() + 16 * MIN);
    dismissOwnerNotice(`stall:${TASK}`);
    await runPMReview();   // another miss: the card's "Tried:" count moves
    await runLadder(Date.now() + DAY + MIN);   // a day later, so the last ask is outside the day window
    expect(eventCount('validation_escalated')).toBe(2);
    expect(stallCards(), 'no second card while he has written nothing').toHaveLength(1);
    expect(standing()).not.toContain(`stall:${TASK}`);
  });

  it('the card he dismissed comes back the first ladder after he has written', async () => {
    await runLadder(Date.now() + 16 * MIN);
    dismissOwnerNotice(`stall:${TASK}`);
    await runPMReview();
    await runLadder(Date.now() + DAY);
    ownerSays('ok');
    await runLadder(Date.now() + 2 * DAY);
    expect(stallCards()).toHaveLength(2);
    expect(standing()).toContain(`stall:${TASK}`);
  });

  it('words from a contact he has not authorised do not lift a dismissal', async () => {
    await runLadder(Date.now() + 16 * MIN);
    dismissOwnerNotice(`stall:${TASK}`);
    await runPMReview();
    await runLadder(Date.now() + DAY);
    ownerSays('hello', { channel: 'imessage', inbound_meta: JSON.stringify({ channel: 'imessage', accountKind: 'agent', authorized: true, relation: 'known_contact' }) });
    await runLadder(Date.now() + 2 * DAY);
    expect(stallCards()).toHaveLength(1);
  });

  it('a card nobody dismissed is still the one card a day later', async () => {
    await runLadder(Date.now() + 16 * MIN);
    await runLadder(Date.now() + DAY);
    expect(stallCards()).toHaveLength(1);
  });

  it('a sent-back task takes its card and the card\'s words with it, on reload too', async () => {
    await runLadder(Date.now() + 16 * MIN);
    decide({ workId: TASK, deciderAgentId: null, verdict: 'send_back', reason: 'The totals page is missing' });
    expect(stateOf()).toBe('sent_back');
    expect(standing()).not.toContain(`stall:${TASK}`);
  });

  it('a task that stops being stuck clears its card', async () => {
    await runLadder(Date.now() + 16 * MIN);
    expect(standing()).toContain(`stall:${TASK}`);
    expect((await relayAnswering(ownerSays('Cancel it.'), 'Cancel it.', 'cancel')).isError).toBe(false);
    expect(stateOf()).toBe('abandoned');
    sweepOwnerNotices();
    expect(noticeRows()).toBe(0);
  });

  it('the card stands on the next dashboard load, and the owner is never texted', async () => {
    await runLadder(Date.now() + 16 * MIN);
    expect(standing()).toContain(`stall:${TASK}`);
    expect(texts).not.toHaveBeenCalled();
  });
});
