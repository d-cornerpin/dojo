// web_browse type with an empty text clears a filled-in field; only a missing text is refused.

import { describe, it, expect, vi } from 'vitest';

const fill = vi.fn(async () => undefined);
const page = { fill, isClosed: () => false, on: () => undefined };
vi.mock('playwright', () => ({
  chromium: { launch: async () => ({ newContext: async () => ({ newPage: async () => page }), newPage: async () => page, on: () => undefined, isConnected: () => true, close: async () => undefined }) },
}));
vi.mock('../../config/platform.js', () => ({ isPrimaryAgent: () => true }));
vi.mock('../model.js', () => ({}));
vi.mock('../../services/vision-model.js', () => ({}));
vi.mock('../../db/connection.js', () => ({}));

import { executeWebBrowse, closeSession, getOrCreateSession } from '../browser.js';

describe('web_browse type', () => {
  it('passes an empty text to the field, and refuses a missing one', async () => {
    Object.assign(getOrCreateSession('agent-a'), { page });
    expect(await executeWebBrowse('agent-a', { action: 'type', selector: '#q', text: '' })).toBe('Typed 0 characters into #q');
    expect(fill).toHaveBeenCalledWith('#q', '');
    expect(await executeWebBrowse('agent-a', { action: 'type', selector: '#q' })).toContain('text is required');
    await closeSession('agent-a');
  });
});
