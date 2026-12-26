// An edit whose own look at the file is refused starts no follower, so the one of the edit before goes on to the end.
import { describe, it, expect, vi, afterEach } from 'vitest';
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

const write = (id: string, value: string) => run('office_write_spreadsheet_range', { file_id: id, sheet_name: 'S', range: 'A1', values: [[value]] });
const onCanvas = () => fs.readFileSync(shown()!.path, 'utf8');
afterEach(() => { vi.useRealTimers(); });

describe('a second Excel edit whose look at the file is refused', () => {
  it('still ends with its content on the canvas', async () => {
    drive.put('book', 'Budget.xlsx', 'old');
    vi.useFakeTimers();
    await write('book', 'first');
    drive.looksLeft = 0;
    await write('book', 'second');
    drive.looksLeft = Infinity;
    drive.save('book');
    drive.save('book');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onCanvas()).toBe('second');
  });
});
