// A Word file made on OneDrive shows in the canvas, as one saved on this Mac does, under its own name.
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
import { getDb } from '../../../../db/connection.js';

const { text } = await scratchDojo('onedrive-canvas');
const run = (name: string, args: Record<string, unknown>) => text(MAIN, name, args);
const shown = () => getCurrentCanvas(MAIN) as { path: string; title: string } | null;
const CREATE = { filename: 'Plan notes', content: [{ type: 'paragraph', text: 'First draft' }] };

describe('a new OneDrive document', () => {
  it('opens in the canvas as a copy, and the result still says where the file is', async () => {
    const out = await run('office_create_word_document', CREATE);
    expect(out).toContain('File ID: new-1\nOpen: https://drive.test/new-1');
    expect(out).toContain('copy of this OneDrive document is now open in the canvas');
    expect(shown()!.title).toBe('Plan notes.docx');
    expect(getDb().prepare("SELECT path FROM turn_artifacts WHERE kind = 'shown'").pluck().all(), 'and Activity can show it').toEqual([shown()!.path]);
    expect(fs.readFileSync(shown()!.path).equals(drive.files.get('new-1')!.bytes)).toBe(true);
  });
});
