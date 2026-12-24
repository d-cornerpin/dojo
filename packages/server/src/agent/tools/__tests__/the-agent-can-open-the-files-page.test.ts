// dashboard_navigate takes the owner to the Files page.
import { describe, it, expect, vi } from 'vitest';

const broadcast = vi.hoisted(() => vi.fn());
vi.mock('../../../gateway/ws.js', () => ({ broadcast, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');

const { text } = await scratchDojo('navigate-files');

describe('the agent can open the Files page', () => {
  it('sends the dashboard to /files', async () => {
    expect(await text(MAIN, 'dashboard_navigate', { page: 'files' })).toContain('Opened the files page');
    expect(broadcast).toHaveBeenCalledWith({ type: 'ui:navigate', data: { path: '/files' } });
  });
});
