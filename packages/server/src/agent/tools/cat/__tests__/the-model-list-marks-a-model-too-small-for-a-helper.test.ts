// list_models marks a model too small to run a helper, and only that one: a spawn would refuse it.

import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN } from '../../__tests__/scratch-dojo.js';

vi.mock('../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { text } = await scratchDojo('model-list-floor');
const { getDb } = await import('../../../../db/connection.js');

describe('the model list and the helper floor', () => {
  it('a 16K model is marked, a 32K one and one of unknown size are not', async () => {
    getDb().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai', 'api_key')").run();
    const add = getDb().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled, context_window)
      VALUES (?, 'p', ?, ?, '["tools"]', 1, ?)`);
    for (const [id, window] of [['little', 16_000], ['enough', 32_000], ['unsized', null]] as const) add.run(id, id, id, window);
    const lines = (await text(MAIN, 'list_models', {})).split('\n');
    const line = (id: string): string => lines.find((l) => l.startsWith(`- ${id} `))!;
    expect(line('little')).toContain('cannot run a helper: too small for an agent');
    expect(line('enough')).not.toContain('cannot run a helper');
    expect(line('unsized')).not.toContain('cannot run a helper');
  });
});
