// Settings, Dojo: Save asks the search service first; a key it refuses is not stored, and the row says why.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getSearchConfig: vi.fn(async () => ({ ok: true, data: { provider: 'brave', hasKey: false } })),
  });
});

import * as api from '../lib/api';
import { SearchRow } from '../components/settings/PlatformTab';

it('stores only a key that works', async () => {
  vi.mocked(api.validateSearchKey).mockResolvedValueOnce({ ok: false, error: 'That key did not work. Check it and try again.' });
  render(<SearchRow />);
  fireEvent.click(await screen.findByRole('button', { name: 'Add key' }));
  fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'typo' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('That key did not work. Check it and try again.');
  expect(api.setSearchConfig).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'right' } });
  expect(screen.queryByText(/did not work/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.setSearchConfig).toHaveBeenCalledWith('brave', 'right'));
  await screen.findByRole('img', { name: 'Key saved' });
});
