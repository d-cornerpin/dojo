// When the canvas copy cannot be had, the OneDrive document is still made, and nothing claims it is on the canvas.
import { describe, it, expect, vi } from 'vitest';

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

describe('a OneDrive document whose copy cannot be read', () => {
  it('is reported made, with no word of the canvas', async () => {
    drive.refusesDownload = true;
    const out = await run('office_create_word_document', CREATE);
    expect(drive.downloads).toBe(1);
    expect(out).toContain('File ID: new-1');
    expect(out).not.toContain('canvas');
    expect(shown()).toBeNull();
  });
});
