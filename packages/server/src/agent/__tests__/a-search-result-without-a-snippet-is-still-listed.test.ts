// One Brave result without a description does not break the search.

import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../permissions.js', () => ({ checkPermission: () => ({ allowed: true }) }));
vi.mock('../../config/loader.js', () => ({ getSearchApiKey: () => 'test-key' }));

import { webSearch } from '../web-tools.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe('a search result with no description', () => {
  it('is listed beside the others', async () => {
    const results = [{ title: 'Bare', url: 'https://example.test/a', description: null }, { title: 'Full', url: 'https://example.test/b', description: 'words' }];
    globalThis.fetch = (() => Promise.resolve(Response.json({ web: { results } }))) as typeof globalThis.fetch;
    const out = await webSearch('agent-a', { query: 'anything' });
    expect(out).toContain('1. Bare');
    expect(out).toContain('2. Full');
  });
});
