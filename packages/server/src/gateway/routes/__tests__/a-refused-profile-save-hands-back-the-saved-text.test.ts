// When a whole-document save is refused as stale, the answer carries the text saved meanwhile so the page can show it.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const store = vi.hoisted(() => ({ text: 'REAL PROFILE', writes: 0 }));
vi.mock('../../../prompt/user-profile.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../prompt/user-profile.js');
  return {
    ...actual,
    readUserProfile: () => store.text,
    readUserProfileForEditor: () => store.text,
    writeUserProfile: (t: string) => { store.text = t; store.writes++; },
  };
});
vi.mock('../../../db/connection.js', () => ({ getDb: () => { throw new Error('no db'); }, getDbPath: () => ':memory:' }));
vi.mock('../../../logger.js', () => {
  const noop = (): void => {};
  return { createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }), setLogLevel: noop, setLogBroadcast: noop, readLogEntries: () => [] };
});
vi.mock('../../ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { configRouter } from '../config.js';

const put = (body: unknown) => configRouter.request('/identity/USER.md', {
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

beforeEach(() => { store.text = 'REAL PROFILE'; store.writes = 0; });

describe('PUT /identity/USER.md hands back the saved text on a stale refusal', () => {
  it('a stale save answers 409 with the current text, writing nothing', async () => {
    const res = await put({ content: 'mine', base: 'OLDER' });
    expect(res.status).toBe(409);
    const body = await res.json() as { ok: boolean; error: string; current?: string };
    expect(body.ok).toBe(false);
    expect(body.current).toBe('REAL PROFILE');
    expect(store.writes).toBe(0);
  });
  it('saving on top of the text handed back stores the new text', async () => {
    const refused = await put({ content: 'mine', base: 'OLDER' });
    const { current } = await refused.json() as { current: string };
    const again = await put({ content: 'mine', base: current });
    expect(again.status).toBe(200);
    expect(store.text).toBe('mine');
  });
  it('a blank refused for no base carries no current text', async () => {
    const res = await put({ content: '' });
    expect(res.status).toBe(400);
    const body = await res.json() as { current?: string };
    expect(body.current).toBeUndefined();
  });
});
