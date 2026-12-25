import { beforeEach, expect, it, vi } from 'vitest';
import { chooseTheme, currentTheme, showTheme } from '../lib/theme';
import { setSetting } from '../lib/api';

vi.mock('../lib/api', () => ({ setSetting: vi.fn(), getSetupStatus: vi.fn() }));
const page = document.documentElement;
beforeEach(() => {
  delete page.dataset.theme;
  vi.clearAllMocks();
});

it('recovers the previous shade after a network error', async () => {
  showTheme('daylight');
  vi.mocked(setSetting).mockRejectedValueOnce(new Error('offline'));
  expect(await chooseTheme('midnight')).toMatch(/could not save/i);
  expect(currentTheme()).toBe('daylight');
});
