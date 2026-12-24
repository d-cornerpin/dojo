// open_browser says it opened something only for a web address: a bare host or a file address can never show in the dock.
import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { run } = await scratchDojo('open-browser');

describe('open_browser', () => {
  it('asks for the full address instead of opening a bare host or a file address', async () => {
    for (const url of ['example.com', 'file:///tmp/page.html']) {
      const r = await run(MAIN, 'open_browser', { url });
      const out = JSON.stringify(r);
      expect(out).toContain('takes a web address (http:// or https://)');
      expect(out).not.toContain('right dock');
    }
  });
});
