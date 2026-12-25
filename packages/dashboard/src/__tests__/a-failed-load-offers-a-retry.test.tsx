import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {}, () => ({ ok: false, error: 'box down' }));
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value };
});

import * as api from '../lib/api';
import { RouterTab } from '../components/settings/RouterTab';
import { WatcherCards } from '../components/WatcherCards';
import { GoogleActivityLog } from '../components/GoogleActivityLog';

beforeEach(() => { vi.clearAllMocks(); });

const cases: Array<[string, () => ReactElement | null, () => unknown]> = [
  ['Router tab', RouterTab, () => api.getRouterConfig],
  ['mail and Teams checks', WatcherCards, () => api.getWatcherStatus],
  ['activity log', GoogleActivityLog, () => api.request],
];

describe.each(cases)('the %s after a failed load', (_name, Part, read) => {
  it('reads again at the tap on Retry', async () => {
    render(<Part />);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    const asked = vi.mocked(read() as () => unknown);
    const before = asked.mock.calls.length;
    fireEvent.click(retry);
    await screen.findByRole('button', { name: 'Retry' });
    expect(asked.mock.calls.length).toBe(before + 1);
  });
});
