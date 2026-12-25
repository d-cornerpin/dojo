import { beforeEach, expect, it, vi } from 'vitest';
import { chooseTheme, currentTheme, showTheme } from '../lib/theme';
import { setSetting } from '../lib/api';

vi.mock('../lib/api', () => ({ setSetting: vi.fn(), getSetupStatus: vi.fn() }));
const page = document.documentElement;
beforeEach(() => {
  delete page.dataset.theme;
  vi.clearAllMocks();
});

it('ignores an older refusal after a newer broadcast of the same shade', async () => {
  showTheme('midnight');
  vi.mocked(setSetting).mockResolvedValueOnce({ ok: false, error: 'Failed' });
  const pending = chooseTheme('daylight');
  showTheme('daylight');
  await pending;
  expect(currentTheme()).toBe('daylight');
});
