// A pass is a dead end when every call was refused (read from its error code) or came back empty.
// The words of a refusal do not decide it.
import { describe, it, expect, vi } from 'vitest';
import { advance, initState, type AgentTurnState, type ToolResultRecord } from '../../../state.js';
import { steerFired } from '../../../steer-queue.js';
import { runPostExecution, POST_EXECUTION_PHASE, type PostExecutionContext } from '../index.js';

vi.mock('../../../../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../memory/message-store.js')>()),
  insertMessageIfAbsent: () => null,
}));

const stateInStep = (overrides: Partial<AgentTurnState> = {}): AgentTurnState => advance(initState({
  agentId: 'helper', contextWindow: 200000, isAutoRouted: false, configuredModelId: 'deepseek-v4-flash', turnNumber: 3,
  lastUserMessageContent: 'hello', lastUserMessageId: 'msg-1',
  inboundChannel: 'dashboard', inboundContext: null,
}), { phase: POST_EXECUTION_PHASE, loopCount: 1, ...overrides });

const one = (r: Partial<ToolResultRecord>): ToolResultRecord[] => [{ toolCallId: 'tc-1', name: 'update_agent', content: '', isError: true, ...r }];
const ctx = (turnToolResults: ToolResultRecord[]): PostExecutionContext =>
  ({ agentId: 'helper', turnNumber: 3, turnToolResults, broadcast: () => {} });
const passes = (results: ToolResultRecord[]): number => runPostExecution(stateInStep(), ctx(results)).state.deadEndPasses;

const CODED = one({ content: 'Permission denied: only the primary agent can call x.', errorCode: 'PERMISSION_DENIED' });

describe('a dead end is read from the refusal code', () => {
  it('a refusal with the code and without the old prefix counts, and the second such pass steers', () => {
    expect(passes(CODED)).toBe(1);
    const second = runPostExecution(stateInStep({ deadEndPasses: 1 }), ctx(CODED));
    expect(second.directive).toBe('continue');
    expect(steerFired(second.state.steerQueue, 'dead-end')).toBe(true);
  });

  it('an error that only says [BLOCKED], with no code, does not count', () => {
    expect(passes(one({ content: '[BLOCKED] not permitted' }))).toBe(0);
  });

  it('a result that is not an error does not count, whatever its text says', () => {
    expect(passes(one({ content: 'The page mentions [BLOCKED by engine] once.', isError: false }))).toBe(0);
  });

  it('an empty search result counts', () => {
    expect(passes(one({ name: 'history_search', content: 'No results found for "x".', isError: false }))).toBe(1);
  });

  it('a result that only quotes the words is not an empty search', () => {
    expect(passes(one({ name: 'file_read', content: 'No results found, the log says, at step 4.', isError: false }))).toBe(0);
    expect(passes(one({ name: 'history_search', content: '[id=ab12] (user) the page said "No results found"', isError: false }))).toBe(0);
  });
});
