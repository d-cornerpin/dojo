// Saving a new technique never takes, writes over or deletes a folder that was already there; a save that is
// refused removes only what it made. Driven through the save_technique tool, as the main agent.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));

const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { home, text } = await scratchDojo('refused-save', { '.dojo/techniques/label-maker/run.py': 'OWN SCRIPT' });

const folder = (name: string): string => path.join(home, '.dojo/techniques', name);
const save = (name: string, instructions: string) =>
  text(MAIN, 'save_technique', { name, display_name: name, description: 'd', instructions });

describe('a refused save of a new technique', () => {
  it('keeps the files that were already in the folder and says where they are', async () => {
    const answer = await save('label-maker', '# T\nRun `./missing.py`.');
    expect(answer).toContain(`${folder('label-maker')} already exists`);
    expect(fs.readdirSync(folder('label-maker'))).toEqual(['run.py']);
  });

  it('leaves no folder of its own behind, so the corrected save goes through', async () => {
    expect(await save('sorter', '# T\nRun `./missing.py`.')).toContain('Refused');
    expect(fs.existsSync(folder('sorter'))).toBe(false);
    expect(await save('sorter', '# T\nSort them.')).toContain('saved successfully');
  });
});
