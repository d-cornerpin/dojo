// A file write that failed this turn with nothing later fixing it, and a reply ending the turn: one steer naming the path.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kit = { db: null as unknown };
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), insertMessageIfAbsent: vi.fn(), insertEngineEventIfAbsent: vi.fn(),
}));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'away' }));
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => kit.db }));

import { endTurn, fakeDb, modelSays, steered } from './post-call-kit.js';

const PATH = '/tmp/a.md';
const FAILED_PATCH = { name: 'file_patch', isError: true, content: 'Error: search string not found.\nNothing was written.', arguments: { path: PATH } };
const REFUSED_SAVE = { name: 'vault_remember', isError: true, content: 'REJECTED' };
/** The failed-save steer this ending fired, or '' when it fired none. */
const steerOf = async (reply: string, toolResults: Parameters<typeof endTurn>[1]): Promise<string> => {
  const out = await endTurn(reply, toolResults);
  expect(steered(out).filter((f) => f === 'failed-save-claim').length).toBeLessThanOrEqual(1);
  return out.state.steerQueue.fired.find((e) => e.floor === 'failed-save-claim')?.content ?? '';
};

beforeEach(() => { kit.db = fakeDb; modelSays(null); });

describe('a failed file write is corrected before done', () => {
  it('a failed patch and a final reply: one steer that names the path and the first line of the error', async () => {
    const steer = await steerOf('The file is updated.', [FAILED_PATCH]);
    expect(steer).toContain('1 file write this turn FAILED');
    expect(steer).toContain('/tmp/a.md (Error: search string not found.)');
    expect(steer).not.toContain('vault_remember');
  });

  it('a later successful write to the same path: no steer', async () => {
    expect(await steerOf('The file is updated.', [FAILED_PATCH, { name: 'file_write', arguments: { path: PATH } }])).toBe('');
  });

  it('a later dry run of the patch wrote nothing: still one steer', async () => {
    const steer = await steerOf('The file is updated.', [FAILED_PATCH, { name: 'file_patch', arguments: { path: PATH, dry_run: true } }]);
    expect(steer).toContain('/tmp/a.md');
  });

  it('a later dry run written as text wrote nothing too: still one steer', async () => {
    const steer = await steerOf('The file is updated.', [FAILED_PATCH, { name: 'file_patch', arguments: { path: PATH, dry_run: 'true' } }]);
    expect(steer).toContain('/tmp/a.md');
  });

  it('a failed read is not a failed write: no steer', async () => {
    expect(await steerOf('Here it is.', [{ name: 'file_read', isError: true, content: 'Error: no such file', arguments: { path: PATH } }])).toBe('');
  });

  it('a turn that ends with the bare no-reply token gets no steer', async () => {
    expect(await steerOf('[no-reply]', [FAILED_PATCH])).toBe('');
  });

  it('a refused save and a failed write in one turn: one steer with both sentences', async () => {
    const steer = await steerOf('All done.', [REFUSED_SAVE, FAILED_PATCH]);
    expect(steer).toContain('All 1 vault_remember call this turn was REJECTED');
    expect(steer).toContain('1 file write this turn FAILED');
    expect(steer.match(/\[System/g)).toHaveLength(1);
  });
});
