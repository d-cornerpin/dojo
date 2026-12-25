import { expect, it, vi } from 'vitest';
import { chooseTheme, currentTheme, showTheme } from '../lib/theme';
import { setSetting } from '../lib/api';

vi.mock('../lib/api', () => ({ setSetting: vi.fn(async () => ({ ok: false, error: 'Failed' })), getSetupStatus: vi.fn() }));

it('goes back to what the server holds, not to the first refused choice', async () => {
  showTheme('midnight');
  await Promise.all([chooseTheme('daylight'), chooseTheme('midnight')]);
  expect(currentTheme()).toBe('midnight');
  vi.mocked(setSetting).mockResolvedValueOnce({ ok: true, data: null } as never);
  await chooseTheme('daylight');
  await chooseTheme('midnight');
  expect(currentTheme()).toBe('daylight');
});
