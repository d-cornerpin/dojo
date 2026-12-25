import { expect, it, vi } from 'vitest';
import { currentTheme, showTheme, startTheme } from '../lib/theme';

vi.mock('../lib/api', () => ({ getSetupStatus: async () => ({ ok: true, data: { theme: 'midnight' } }) }));

it('keeps a change received after the initial read started', async () => {
  delete document.documentElement.dataset.theme;
  const pending = startTheme();
  showTheme('daylight');
  await pending;
  expect(currentTheme()).toBe('daylight');
});
