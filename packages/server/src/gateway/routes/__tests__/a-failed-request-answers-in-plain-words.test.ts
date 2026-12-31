// A request that fails answers with what happened and what to do; the error's own text goes to the log only.

import { describe, it, expect, vi } from 'vitest';

const RAW = 'SQLITE_CORRUPT: database disk image is malformed at /Users/someone/.dojo/data/dojo.db';
const { logged } = vi.hoisted(() => ({ logged: [] as string[] }));

vi.mock('../../../logger.js', () => ({
  createLogger: () => ({
    debug: () => {}, info: () => {},
    warn: (message: string) => { logged.push(message); },
    error: (message: string) => { logged.push(message); },
  }),
}));
vi.mock('../../../costs/tracker.js', () => ({ getCostSummary: (): never => { throw new Error(RAW); } }));

import { costsRouter } from '../costs.js';

describe('a request that fails', () => {
  it('answers in plain words and keeps the technical text in the log', async () => {
    const res = await costsRouter.request('/summary');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: 'The costs could not be loaded. Reload the page.' });
    expect(logged.join('\n')).toContain(RAW);
  });
});
