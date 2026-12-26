// When a turn ends with something for Activity, every open dashboard is told to ask again; any other turn is quiet.
import { beforeEach, expect, it, vi } from 'vitest';

const frames = vi.hoisted(() => [] as string[]);
vi.mock('../../../../../db/connection.js', async () => (await import('../../../__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: (e: { type: string }) => { frames.push(e.type); } }));
vi.mock('../../../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: vi.fn(async () => 'ran') }) }));

import { runMigrations } from '../../../../../db/migrations.js';
import { insertEngineEvent, insertMessage } from '../../../../../memory/message-store.js';
import { startTurn } from '../../../turn-record.js';
import { initState } from '../../../state.js';
import { runTurnTeardown, type TeardownContext } from '../index.js';
import { freshReplyDb, testDb, AGENT } from '../../../__tests__/helpers/reply-sender.js';

beforeEach(() => { freshReplyDb(runMigrations); frames.length = 0; });

it.each([['the main agent', AGENT, true], ['a helper', 'another', false]])('after a board event to %s', async (_who, main, told) => {
  testDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(main);
  const { clearPlatformConfigCache } = await import('../../../../../config/platform.js');
  clearPlatformConfigCache();
  const event = insertEngineEvent({ agentId: AGENT, content: 'due', originIntent: 'tracker', work: null });
  const turnNumber = startTurn({ agentId: AGENT, kind: 'engine', subjectKind: 'engine_event', subjectId: event.id, rootKind: null, rootId: null, sourceMessageId: null, convKey: null });
  const { id } = insertMessage({ agentId: AGENT, role: 'assistant', content: 'The plumber is booked', turnNumber });
  await runTurnTeardown(initState({
    agentId: AGENT, contextWindow: 200_000, isAutoRouted: false, configuredModelId: 'model-1', turnNumber,
    lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: 'dashboard', inboundContext: null,
  }), {
    agentId: AGENT, turnNumber, db: testDb(), chosenConvKey: null, chosenConversationId: null, terminalAnswerRowId: id, triggerWorkId: null,
    toolPhaseEndedByRepeats: false, isA2ATurn: false, isEngineTurn: true, turnStartedAt: '2030-01-01 00:00:00', inboundChannel: 'dashboard', inboundContext: null,
    counterparty: { kind: 'user', name: 'the engine', relation: 'engine', channel: 'engine', senderId: null, threadId: null, senderIsAgent: false },
    reArmIfStrandedNoAnswer: () => {}, stopStatusHeartbeat: () => {}, claimedWake: null, turnCtx: { agentId: AGENT, root: null, retryAt: null },
  } as unknown as TeardownContext);
  expect(frames.includes('activity:changed')).toBe(told);
});
