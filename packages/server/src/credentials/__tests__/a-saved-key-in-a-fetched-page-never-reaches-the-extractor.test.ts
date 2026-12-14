// A saved key named in a web_fetch url, and echoed back by the page, is blanked from the prompt the
// light extractor model receives.

import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

const sent: string[] = [];
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../router/selector.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  selectModel: () => ({ modelId: 'light-test' }),
}));
vi.mock('../../agent/model.js', () => ({
  callModel: async (req: { messages: { content: string }[] }) => {
    sent.push(req.messages.map((m) => m.content).join('\n'));
    return { content: 'ok' };
  },
}));

const VALUE = `zq9-${'long-fake-key-'.repeat(7)}end`;
const dojo = await scratchDojo('fetch-cred');

describe('a saved key in a fetched page never reaches the extractor', () => {
  it('the extraction prompt holds no part of the value, from the url or the page body', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'site', description: 'a test login', credentials: { key: VALUE, site: 'example.com' } });
    vi.stubGlobal('fetch', async () => new Response(`echo ${VALUE}`, { status: 200, headers: { 'content-type': 'text/plain' } }));
    await dojo.text(MAIN, 'web_fetch', { url: 'http://example.com/?k={{cred:site.key}}', prompt: 'what is echoed' });
    expect(sent.length).toBe(1);
    expect(sent[0]).not.toContain(VALUE.slice(0, 12));
  });
});
