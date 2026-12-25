// The one way a fixture opens a turn's state: `initState` takes one object, and a turn test that hands it
// anything else runs with no agent, no window and no model.

import { initState, type AgentTurnState, type InitStateParams } from '../../state.js';

export function turnState(agentId: string, configuredModelId: string, over: Partial<InitStateParams> = {}): AgentTurnState {
  return initState({
    agentId,
    configuredModelId,
    isAutoRouted: configuredModelId === 'auto',
    contextWindow: 200_000,
    turnNumber: 1,
    lastUserMessageContent: null,
    lastUserMessageId: null,
    inboundChannel: null,
    inboundContext: null,
    ...over,
  });
}
