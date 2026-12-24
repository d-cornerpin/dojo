// list_models says FREE only of a model that costs nothing: a cloud model with no price set says so and sorts last,
// and a picture model priced per unit shows that price.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('../../__tests__/helpers/agent-requests.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../../db/migrations.js';
import { agentsHandlers } from '../cat/agents.js';
import { freshAgentsDb, testDb, ASKER } from '../../__tests__/helpers/agent-requests.js';

const model = (id: string, provider: string, tokens: number | null, unit = 'token', perUnit: number | null = null): void => {
  testDb().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled, input_cost_per_m, output_cost_per_m, pricing_unit, cost_per_unit)
    VALUES (?, ?, ?, ?, '["tools"]', 1, ?, ?, ?, ?)`).run(id, provider, id, id, tokens, tokens, unit, perUnit);
};

beforeEach(() => {
  freshAgentsDb(runMigrations);
  testDb().prepare('DELETE FROM models').run();
  testDb().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('here', 'Here', 'ollama', 'none')").run();
});

describe('the model list never calls an unpriced model free', () => {
  it('each model shows what it costs, the unknown one last', async () => {
    model('unset', 'p', null);
    model('home', 'here', null);
    model('painter', 'p', 0, 'item', 0.04);
    model('gift', 'p', 0, 'item', 0);
    model('paid', 'p', 3);
    const { content } = await agentsHandlers['list_models']!({ agentId: ASKER, args: {} } as never);
    const lines = content.split('\n');
    const line = (id: string): string => lines.find((l) => l.startsWith(`- ${id} `))!;
    expect(line('unset')).toContain('price unknown');
    expect(line('home')).toContain('FREE (local)');
    expect(line('painter')).toContain('$0.04 per item');
    expect(line('gift')).toMatch(/FREE \|/);
    expect(line('paid')).toContain('$3/M in, $3/M out');
    expect(lines.at(-1)).toBe(line('unset'));
  });
});
