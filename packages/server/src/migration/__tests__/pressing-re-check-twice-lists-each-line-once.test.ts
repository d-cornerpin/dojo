// Two checks running at once still leave a checklist with every line once.
import { describe, it, expect, vi } from 'vitest';
import { boxAfterAnImport, CONTENTS } from './a-box-after-an-import.js';

const db = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => db.current }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../step-classify.js', async (original) => ({ ...await original<object>(), commandExists: () => true }));
vi.mock('../../services/ollama.js', () => ({ listOllamaModelNames: async () => [] }));

import { runPostMigrationChecks, getChecks } from '../checks.js';

describe('the post-import checklist', () => {
  it('holds each line once after two runs at once', async () => {
    db.current = boxAfterAnImport();
    const manifest = { contents: { ...CONTENTS, ollama_models: ['m'] } as never };
    await Promise.all([runPostMigrationChecks(manifest), runPostMigrationChecks(manifest)]);
    const ids = getChecks().map((c) => c.id);
    expect(ids).toEqual([...new Set(ids)]);
    expect(ids).toContain('ollama-model-m');
  });
});
