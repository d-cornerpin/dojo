// dashboard_navigate takes the owner to the Activity page.
import { describe, it, expect, vi } from 'vitest';

const broadcast = vi.hoisted(() => vi.fn());
vi.mock('../../../gateway/ws.js', () => ({ broadcast, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');

const { text } = await scratchDojo('navigate-activity');

describe('the agent can open the Activity page', () => {
  it('sends the dashboard to /activity', async () => {
    expect(await text(MAIN, 'dashboard_navigate', { page: 'activity' })).toContain('Opened the activity page');
    expect(broadcast).toHaveBeenCalledWith({ type: 'ui:navigate', data: { path: '/activity' } });
  });
});
