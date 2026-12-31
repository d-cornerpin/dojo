// What an agent reads about publishing says that grants decide who can use the technique.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), refreshEmbedding: vi.fn() }));

const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { run } = await scratchDojo('publishing-words');
const { getDb } = await import('../../db/connection.js');
const { toolResultOf } = await import('../../agent/tools/index.js');
const { getAllToolDefinitions } = await import('../../agent/tools/definitions.js');

const describe_ = (name: string): string => JSON.stringify(getAllToolDefinitions().find((t) => t.name === name));

describe('the publishing tools say who can use a published technique', () => {
  it('publish_technique names the grants and promises no one else', () => {
    expect(describe_('publish_technique')).toContain('depends on their grants');
    expect(describe_('publish_technique')).not.toMatch(/all agents/i);
  });

  it('save_technique with publish promises only the granted agents', () => {
    expect(describe_('save_technique')).toContain('agents granted it can use_technique it');
  });

  it('the answer to technique_finalize names the grants', async () => {
    await run(MAIN, 'save_technique', { name: 'weekly-report', display_name: 'Weekly report', description: 'd', instructions: '# Weekly report\nSend it.' });
    getDb().prepare("UPDATE techniques SET state = 'needs_setup' WHERE id = 'weekly-report'").run();
    const r = toolResultOf(await run(MAIN, 'technique_finalize', { technique: 'weekly-report' }));
    expect(r.isError).toBe(false);
    expect(r.content).toContain('depends on their grants');
  });
});
