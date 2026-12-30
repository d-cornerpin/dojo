// An older contact search that answers after a newer one does not replace the newer list.

import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value };
});

import * as api from '../lib/api';
import { ContactsPanel } from '../components/ContactsPanel';

const list = (name: string) => ({
  ok: true, data: { total: 1, contacts: [{ id: name, display_name: name, emails: [], phones: [], imessage_handles: [], tags: [], updated_at: '2026-10-30T00:00:00Z' }] },
}) as never;
const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
afterEach(() => { vi.useRealTimers(); });

it('keeps the list of the newest search', async () => {
  vi.useFakeTimers();
  let older!: (answer: never) => void;
  vi.mocked(api.listContactsApi).mockResolvedValue(list('Alex'));
  render(<ContactsPanel />);
  await wait();
  await vi.waitFor(() => screen.getByText('Alex'));
  expect(api.listContactsApi).toHaveBeenCalledTimes(1);

  vi.mocked(api.listContactsApi).mockReturnValueOnce(new Promise((done) => { older = done; }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'B' } });
  await wait();
  vi.mocked(api.listContactsApi).mockResolvedValue(list('Bea'));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Be' } });
  await wait();

  await vi.waitFor(() => screen.getByText('Bea'));
  await act(async () => { older(list('Alex')); });
  expect(screen.getByText('Bea')).toBeTruthy();
  expect(screen.queryByText('Alex')).toBeNull();
});
