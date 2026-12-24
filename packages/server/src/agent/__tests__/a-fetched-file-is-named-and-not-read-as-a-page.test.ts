// web_fetch reads text. A PDF or a picture behind a link is named, never decoded and handed on as a page.

import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../permissions.js', () => ({ checkPermission: () => ({ allowed: true }) }));
vi.mock('../../config/platform.js', () => ({ isPrimaryAgent: () => true }));
vi.mock('../../config/loader.js', () => ({ getSearchApiKey: () => null }));

import { webFetch } from '../web-tools.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const serves = (type: string): void => {
  globalThis.fetch = (() => Promise.resolve(new Response('%PDF-1.7 body', { headers: { 'content-type': type } }))) as typeof globalThis.fetch;
};

describe('a link to a file', () => {
  it.each(['application/pdf', 'image/png', 'application/zip', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])(
    '%s is named, with what to do', async (type) => {
      serves(type);
      const out = await webFetch('agent-a', { url: 'https://example.test/menu' });
      expect(out).toContain(`a file of type ${type}`);
      expect(out).toContain('pdf_read');
      expect(out).not.toContain('Fetched from');
    });

  it.each(['text/csv', 'application/ld+json; charset=utf-8', 'application/rss+xml', 'application/javascript'])('%s is read', async (type) => {
    serves(type);
    expect(await webFetch('agent-a', { url: 'https://example.test/data' })).toContain('Fetched from');
  });
});
