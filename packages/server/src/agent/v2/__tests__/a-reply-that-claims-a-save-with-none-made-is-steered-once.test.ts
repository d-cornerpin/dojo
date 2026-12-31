// The reply says something was saved or written and this turn saved nothing: the save floor steers it once, to
// correct itself or to say plainly that it is not saved. A save that was made, or no claim, never steers.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kit = { db: null as unknown };
vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), insertMessageIfAbsent: vi.fn(), insertEngineEventIfAbsent: vi.fn(),
}));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'away' }));
vi.mock('../../../db/connection.js', () => ({ getDb: () => kit.db }));

import { endTurn, fakeDb, modelSays, steered } from '../steps/post-call-classify/__tests__/post-call-kit.js';

const CLAIM = 'Saved, it is in your notes.';
/** How many times the floor steered on this ending reply, after the turn's earlier tool results. */
const fired = async (reply: string, toolResults: Parameters<typeof endTurn>[1] = []): Promise<number> =>
  steered(await endTurn(reply, toolResults)).filter((f) => f === 'failed-save-claim').length;

beforeEach(() => { kit.db = fakeDb; });

describe('a reply that claims a save with none made is steered once', () => {
  it('the reply claims a save on a turn that saved nothing: steered once', async () => {
    modelSays({ claims_saved_or_written: true });
    expect(await fired(CLAIM)).toBe(1);
  });

  it('the same claim after a memory this turn saved: not steered', async () => {
    modelSays({ claims_saved_or_written: true });
    expect(await fired(CLAIM, [{ name: 'vault_remember', content: 'Remembered.' }])).toBe(0);
  });

  it('the same claim after a patch that only previewed: steered; after a real patch: not', async () => {
    modelSays({ claims_saved_or_written: true });
    expect(await fired(CLAIM, [{ name: 'file_patch', arguments: { path: '/tmp/a.md', dry_run: true } }])).toBe(1);
    expect(await fired(CLAIM, [{ name: 'file_patch', arguments: { path: '/tmp/a.md' } }])).toBe(0);
  });

  it('the decision model is unsure: not steered', async () => {
    modelSays({});
    expect(await fired(CLAIM)).toBe(0);
  });

  it('the decision model says no: not steered', async () => {
    modelSays({ claims_saved_or_written: false });
    expect(await fired(CLAIM)).toBe(0);
  });

  // A save is any writing tool that is not a send: a shell write, a PDF, a sheet. A send is not a save.
  it('a save made by a writing tool counts, a send does not', async () => {
    modelSays({ claims_saved_or_written: true });
    expect(await fired(CLAIM, [{ name: 'shell', arguments: { script: 'echo x > /tmp/groceries.txt' } }])).toBe(0);
    expect(await fired(CLAIM, [{ name: 'pdf_create', arguments: { filename: 'list.pdf' } }])).toBe(0);
    expect(await fired(CLAIM, [{ name: 'sheets_write', arguments: { spreadsheet_id: 's1' } }])).toBe(0);
    expect(await fired(CLAIM, [{ name: 'imessage_send', arguments: { recipient: 'PERSON', message: 'hi' } }])).toBe(1);
  });

  it('a file fetched to a named place counts; a picture made to be looked at and a previewed patch do not', async () => {
    modelSays({ claims_saved_or_written: true });
    expect(await fired(CLAIM, [{ name: 'onedrive_download', arguments: { item_id: 'i', save_path: '/tmp/list.pdf' } }])).toBe(0);
    expect(await fired(CLAIM, [{ name: 'show_to_user', arguments: { file_paths: ['/tmp/a.png'] } }])).toBe(1);
    expect(await fired(CLAIM, [{ name: 'mac_control', arguments: { action: 'display' } }])).toBe(1);
    expect(await fired(CLAIM, [{ name: 'file_patch', arguments: { path: '/tmp/a.txt', patches: [], dry_run: true } }])).toBe(1);
  });
});
