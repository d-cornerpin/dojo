// A later Word edit of a OneDrive file brings its one canvas copy up to date; two files of one name have a copy each.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';

vi.mock('../../../../microsoft/auth.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.auth);
vi.mock('../../../../microsoft/accounts.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.accounts);
vi.mock('../../../../microsoft/activity-log.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.activity);
vi.mock('../../../../microsoft/graph-fetch.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.graph);
vi.mock('../../../../microsoft/onedrive-chunk.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.chunk);
vi.mock('../../../../gateway/ws.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.ws);

import { drive } from './helpers/fake-onedrive.js';
import { scratchDojo, MAIN } from '../../__tests__/scratch-dojo.js';
import { getCurrentCanvas } from '../../../canvas-state.js';

const { text } = await scratchDojo('onedrive-canvas');
const run = (name: string, args: Record<string, unknown>) => text(MAIN, name, args);
const shown = () => getCurrentCanvas(MAIN) as { path: string; title: string } | null;
const CREATE = { filename: 'Plan notes', content: [{ type: 'paragraph', text: 'First draft' }] };

describe('an edit of a OneDrive file', () => {
  it('refreshes the same view with the new Word content', async () => {
    await run('office_create_word_document', CREATE);
    const first = shown()!.path;
    drive.events.length = 0;
    await run('office_append_to_word_document', { file_id: 'new-1', content: [{ type: 'paragraph', text: 'Second part' }] });
    expect(shown()!.path).toBe(first);
    expect(fs.readFileSync(first).equals(drive.files.get('new-1')!.bytes)).toBe(true);
    expect(drive.events).toContainEqual(expect.objectContaining({ type: 'canvas:updated', data: { path: first } }));
  });

  it('keeps files of one name apart', async () => {
    await run('office_create_word_document', CREATE);
    const first = shown()!.path;
    await run('office_create_word_document', CREATE);
    expect(shown()!.path).not.toBe(first);
  });
});
