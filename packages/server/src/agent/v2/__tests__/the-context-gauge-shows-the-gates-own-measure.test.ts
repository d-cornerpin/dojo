// The context gauge: each routine window check sends the dashboard exactly one agent:window frame carrying the
// gate's own percent for the model the call will dial. A conversation over its room reads 96, never more; a
// routed agent reads at the dialled model's window. The agent route answers with the same kept number and
// never measures a second time.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AgentDetail, AgentWindowEvent, WsEvent } from '@dojo/shared';

vi.mock('../../../db/connection.js', async () => (await import('../../../memory/__tests__/helpers/one-writer-box.js')).connectionMock());
vi.mock('../../../agent/model.js', async () => (await import('../../../memory/__tests__/helpers/one-writer-box.js')).modelMock());

const wsEvents: WsEvent[] = [];
vi.mock('../../../gateway/ws.js', () => ({
  broadcast: (e: WsEvent) => { wsEvents.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));
vi.mock('../../../services/resource-monitor.js', () => ({ canSpawnAgent: () => ({ allowed: true }) }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {}, getAgentUptime: () => 0 }), stopAgent: vi.fn() }));
vi.mock('../../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../../config/platform.js')>()), isPrimaryAgent: (id: string) => id === 'main', getPrimaryAgentId: () => 'main',
}));

import { box, seedBox, AGENT, OWN } from '../../../memory/__tests__/helpers/one-writer-box.js';
import { estimateAssembledTokens } from '../../../memory/compaction.js';
import * as assembler from '../../../memory/assembler.js';
import { __resetEstimateCacheForTests } from '../../../memory/assembled-estimate-cache.js';
import { initState } from '../state.js';
import { condenseForTheDialedModel, runContextGates, windowPercent, windowPercentShown } from '../steps/pre-call-gates/context-gates.js';
import { agentsRouter } from '../../../gateway/routes/agents.js';

const WINDOW = 32_000;   // OWN's window in the box

// The gate's own number for this conversation, model and window.
const gaugeOf = async (contextWindow: number, modelId: string) =>
  windowPercent(await estimateAssembledTokens(AGENT, contextWindow, modelId), contextWindow);

const check = (contextWindow: number, dialedModelId = OWN) =>
  condenseForTheDialedModel({ agentId: AGENT, dialedModelId, contextWindow, writerModelId: OWN, measureOnly: true });

const gaugeFrames = (): AgentWindowEvent[] => wsEvents.filter((e): e is AgentWindowEvent => e.type === 'agent:window');

const routeData = async (id: string): Promise<AgentDetail> => {
  const res = await agentsRouter.request(`/${id}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as { data: AgentDetail }).data;
};

beforeEach(async () => {
  __resetEstimateCacheForTests();
  wsEvents.length = 0;
});
afterEach(() => { box.db?.close(); box.db = null; });

describe('the agent route answers with the kept window percent', () => {
  it('answers windowPercent null before any measure', async () => {
    await seedBox();
    expect((await routeData(AGENT)).windowPercent).toBe(null);
  });

  it('answers the same percent the last check\'s frame carried', async () => {
    await seedBox();
    await check(WINDOW);
    expect((await routeData(AGENT)).windowPercent).toBe(gaugeFrames()[0].percent);
  });

  it('the request itself runs no assembly', async () => {
    await seedBox();
    const assembly = vi.spyOn(assembler, 'measureView');
    await routeData(AGENT);
    expect(assembly).not.toHaveBeenCalled();
    assembly.mockRestore();
  });
});

describe('the context gauge shows the gate\'s own measure', () => {
  it('one check sends exactly one agent:window frame, the percent the gate keeps', async () => {
    await seedBox();
    await check(WINDOW);
    const frames = gaugeFrames();
    expect(frames).toHaveLength(1);
    const shown = windowPercentShown(AGENT);
    expect(frames[0]).toEqual({ type: 'agent:window', agentId: AGENT, percent: shown });
    expect(shown).toBe(await gaugeOf(WINDOW, OWN));
  });

  it('a conversation larger than the view reads 96, never more', async () => {
    await seedBox(40, 'Manifest line: crate, bay, weight, seal. '.repeat(200));
    await check(WINDOW);
    expect(gaugeFrames().map((f) => f.percent)).toEqual([96]);
    expect(windowPercentShown(AGENT)).toBe(96);
  });

  it('a look measures its own page, not the main conversation', async () => {
    await seedBox(40, 'Manifest line: crate, bay, weight, seal. '.repeat(200));
    const state = initState({ agentId: AGENT, turnNumber: 1 } as Parameters<typeof initState>[0]);
    await runContextGates(state, { agentId: AGENT, contextWindow: WINDOW, contextModelId: OWN, configuredModelId: OWN, isAutoRouted: false, engineIntent: 'look' } as never);
    expect(windowPercentShown(AGENT)).toBeLessThan(96);
  });

  it('a routed agent\'s frame uses the dialled model\'s window', async () => {
    await seedBox();
    const DIAL = 'model-dial';
    const dialedWindow = 128_000;
    box.db!.prepare(
      "INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, is_enabled) VALUES (?, 'p-own', 'Dial', 'dial', '[\"text\",\"tools\"]', ?, 4096, 0, 1)",
    ).run(DIAL, dialedWindow);
    box.db!.prepare("UPDATE agents SET model_id = 'auto' WHERE id = ?").run(AGENT);
    await check(dialedWindow, DIAL);   // the routed gate measures for the pick it locked, at that pick's window
    const frames = gaugeFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0].percent).toBe(await gaugeOf(dialedWindow, DIAL));
    expect(frames[0].percent).toBe(windowPercentShown(AGENT));
    expect(frames[0].percent).not.toBe(await gaugeOf(WINDOW, DIAL));
  });
});
