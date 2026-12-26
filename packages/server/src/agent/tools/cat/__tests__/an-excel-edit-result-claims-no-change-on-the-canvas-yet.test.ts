// Excel may not have saved yet, so the result of an edit does not tell the agent the change is on the canvas.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../../microsoft/auth.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.auth);
vi.mock('../../../../microsoft/accounts.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.accounts);
vi.mock('../../../../microsoft/activity-log.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.activity);
vi.mock('../../../../microsoft/graph-fetch.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.graph);
vi.mock('../../../../microsoft/onedrive-chunk.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.chunk);
vi.mock('../../../../gateway/ws.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.ws);

import { drive } from './helpers/fake-onedrive.js';
import { scratchDojo, MAIN } from '../../__tests__/scratch-dojo.js';

const { text } = await scratchDojo('onedrive-canvas');
const run = (name: string, args: Record<string, unknown>) => text(MAIN, name, args);

const write = (id: string, value: string) => run('office_write_spreadsheet_range', { file_id: id, sheet_name: 'S', range: 'A1', values: [[value]] });

describe('the result of an Excel edit on OneDrive', () => {
  it('does not say the canvas has been updated', async () => {
    drive.savesAtOnce = true;
    drive.put('book', 'Budget.xlsx', 'old');
    const out = await write('book', 'new');
    expect(out).toContain('do not say the change is already visible there');
    expect(out).toContain('The change is made');
    expect(out).not.toContain('has been updated');
    expect(out).toContain('a download or a mail of the file may still have the earlier content');
  });
});
