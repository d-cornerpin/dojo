// Whole turns with a scripted agent and real slow commands: a command that still runs when its person has waited unheard goes
// on in the background, the agent says its line, and the command's whole result brings it back with the answer.
import { beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => './helpers/scripted-turn.js');
vi.mock('../../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../../services/safe-senders.js', async (orig) => ({ ...(await orig<object>()), isOwnerIMessageRecipient: (r: string) => r === '+15550100001' }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});
vi.mock('../../../logger.js', async () => (await import(H)).loggerMock());

import '../../tools/cat/comms.js';   // first, so that the send tool reads the bridge's status above
import { model } from './helpers/scripted-turn.js';
import { ANSWER, LINE, commandEnds, notices, readRuns, runs, search, sent, steers, useSlowCommands, verdicts } from './helpers/slow-command.js';
import { ENGINE_START_ACK_AFTER_MS } from '../../turn-context.js';
import { call, FIRST, results, together, turn, writes } from '../../../work/__tests__/helpers/contact-desk.js';

const STILL = 'This command is still running, now in the background';

useSlowCommands();
beforeEach(() => writes('ask', 'What was the total?'));

it('the agent says its line while the command runs on, and the whole result brings it back with the answer', async () => {
  await turn(search(2), { content: LINE });
  expect(runs()).toEqual(['started']);
  expect(results()[0]).toContain(STILL);
  expect(results()[0]).toContain('Starting it again would run it twice');
  expect([sent('engine-ack'), model.calls.length]).toEqual([[LINE], 2]);

  await commandEnds();
  expect(runs()).toEqual(['started', 'ended']);
  expect(notices()[0]).toContain('first-line\nthe total is 42');
  await turn({ content: ANSWER });
  expect(sent('auto-route')).toEqual([ANSWER]);
});

it('its line is not held when it promises the result', async () => {
  verdicts.promises_later_follow_up = true;
  await turn(search(2), { content: LINE }, { content: ANSWER });
  expect([sent('engine-ack'), model.calls.length, steers()]).toEqual([[LINE], 2, []]);
  await commandEnds();
});

it('a command that begins after the mark has its own time first, then goes on in the background', async () => {
  const now = Date.now.bind(Date);
  let late = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => now() + late);
  await turn({ ...search(2), during: () => { late = ENGINE_START_ACK_AFTER_MS + 1000; } }, { content: LINE });
  expect(results()[0]).toContain(STILL);
  expect(sent('engine-ack')).toEqual([LINE]);
  await commandEnds();
});

it('a command that a later call of the same answer waits for is waited for, so the two never overlap', async () => {
  await turn(together(search(1), readRuns()), { content: ANSWER });
  expect(results()[0]).toContain('started\\nended');
  expect(notices()).toEqual([]);
});

it('a command that ends in time gives its result to the call', async () => {
  await turn(search(0), { content: ANSWER });
  expect(results()[0]).toContain('the total is 42');
  expect([sent('auto-route'), notices()]).toEqual([[ANSWER], []]);
});

it('once the agent has told the person something, the call waits for its result', async () => {
  await turn(call('imessage_send', { recipient: FIRST, message: 'Looking now.' }), search(1), { content: ANSWER });
  expect(results()[1]).toContain('the total is 42');
  expect(notices()).toEqual([]);
});
