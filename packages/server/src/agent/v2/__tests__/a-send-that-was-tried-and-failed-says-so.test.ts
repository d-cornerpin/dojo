// An iMessage the agent tried to send and that did not go leaves a mark beside it with the reason; one refused before
// it was tried leaves none, and one that may have gone is not called lost. Real tools (stand-in `imsg`, Graph's answer
// faked at fetch) and result step.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

vi.mock('../../../microsoft/auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getValidAccessTokenForAccount: async () => 'tok' }));
vi.mock('../../../microsoft/accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: () => ({ account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, sendEmail: true } }),
}));

import '../../tools/cat/comms.js';
import { parseOutboundRouting } from '@dojo/shared';
import { executeTool } from '../../tools/index.js';
import { toolResultOf } from '../../tool-outcome.js';
import { initState } from '../state.js';
import { recordToolResultEffects } from '../steps/execute/post-result.js';
import { testDb, AGENT, PERSON } from './helpers/reply-sender.js';
import { imsgToolWorld, imsgCalls, requestByIMessage } from './helpers/imsg-tool-send.js';

imsgToolWorld('echo "no such buddy" >&2; exit 1');

/** The marks the send left in the chat. */
async function marksOf(name: string, args: Record<string, unknown>): Promise<string[]> {
  requestByIMessage();
  const tc = { id: 'call-1', name, arguments: { message: 'On my way', ...args } };
  const result = toolResultOf(await executeTool(AGENT, tc));
  expect(result.isError).toBe(true);
  const marks: string[] = [];
  const counterparty = { kind: 'user', channel: 'imessage', senderId: PERSON };
  await recordToolResultEffects(initState({ agentId: AGENT, turnNumber: 7 } as never), tc, result,
    { agentId: AGENT, turnNumber: 7, db: testDb(), counterparty, persistRoutingMarker: (l: string) => marks.push(l) } as never);
  return marks;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('a send that did not go', () => {
  it('is marked as not delivered, with the reason, when it was tried', async () => {
    const [mark, ...more] = await marksOf('imessage_send', { recipient: PERSON });
    expect(imsgCalls().length).toBeGreaterThan(0);
    expect(more).toEqual([]);
    const routed = parseOutboundRouting(`[Reply routed via ${mark}]`);
    expect(routed).toMatchObject({ channel: 'imessage', state: { kind: 'not delivered' } });
    expect(routed!.state!.reason).toBeTruthy();
  });

  it('has no mark when it was refused before it was tried', async () => {
    expect(await marksOf('imessage_send', { recipient: '+14045550123' })).toEqual([]);
    expect(imsgCalls()).toEqual([]);
  });

  it('may have gone when Teams took it and gave no id for it', async () => {
    const graph = vi.fn(async () => new Response('{}', { status: 201, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', graph);
    expect(await marksOf('teams_send_message', { chat_id: 'c1' })).toEqual(['teams (not delivered: it may already have gone)']);
    expect(graph).toHaveBeenCalledTimes(1);
  });
});
