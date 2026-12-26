// Two edits before Excel has saved either: the canvas goes on looking, past the first save, to the last one.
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

describe('two quick Excel edits', () => {
  it('end with the last content on the canvas', async () => {
    drive.put('book', 'Budget.xlsx', 'old');
    vi.useFakeTimers();
    await write('book', 'first');
    await write('book', 'second');
    await vi.advanceTimersByTimeAsync(18_000);
    drive.save('book');
    await vi.advanceTimersByTimeAsync(12_000);
    drive.save('book');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onCanvas()).toBe('second');
  });
});
