// An agent's page describes its model exactly as the Models page does, an item-priced model included.
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { AgentDetail, Model } from '@dojo/shared';

vi.mock('../../../db/connection.js', async () => (await import('../../../memory/__tests__/helpers/one-writer-box.js')).connectionMock());
vi.mock('../../../agent/model.js', async () => (await import('../../../memory/__tests__/helpers/one-writer-box.js')).modelMock());
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {}, getAgentUptime: () => 0 }), stopAgent: vi.fn() }));

import { box, seedBox, AGENT, OWN } from '../../../memory/__tests__/helpers/one-writer-box.js';
import { agentsRouter } from '../agents.js';
import { configRouter } from '../config.js';

const agentModel = async (id: string): Promise<Model | null> => {
  const res = await agentsRouter.request(`/${id}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as { data: AgentDetail }).data.model;
};

afterEach(() => { box.db?.close(); box.db = null; });

describe('an agent\'s model reads like the Models page', () => {
  it('shows an item-priced model as item-priced with a known price', async () => {
    await seedBox(0);
    box.db!.prepare("UPDATE models SET pricing_unit = 'item', cost_per_unit = 0.04 WHERE id = ?").run(OWN);
    const model = await agentModel(AGENT);
    expect(model?.pricingUnit).toBe('item');
    expect(model?.priceUnknown).toBe(false);
  });

  it('matches the Models page field for field for a token-priced model', async () => {
    await seedBox(0);
    box.db!.prepare('UPDATE models SET output_cost_per_m = 2 WHERE id = ?').run(OWN);
    const page = ((await (await configRouter.request('/models')).json()) as { data: Model[] }).data;
    expect(await agentModel(AGENT)).toEqual(page.find((m) => m.id === OWN));
  });
});
