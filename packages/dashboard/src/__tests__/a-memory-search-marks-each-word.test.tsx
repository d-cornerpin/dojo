// A search of several words marks each one in the result; only a summary, which opens, is a button.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { MemorySearch } from '../components/MemorySearch';

it('marks both words, and opens the summary only', async () => {
  vi.mocked(api.getEmbeddingStatus).mockResolvedValue({ ok: false, error: 'offline' } as never);
  vi.mocked(api.searchMemory).mockResolvedValue({ ok: true, data: [
    { id: 'm1', type: 'message', snippet: 'an appointment with the dentist', timestamp: '', tokenCount: 1 },
    { id: 's1', type: 'summary', snippet: 'the visit', timestamp: '', tokenCount: 1 },
  ] } as never);
  const opened = vi.fn();
  const { container } = render(<MemorySearch agentId="a" onSelectResult={opened} />);
  fireEvent.change(screen.getByLabelText('Search memory'), { target: { value: 'dentist appointment' } });
  const summary = await screen.findByRole('button', { name: /the visit/ });
  expect([...container.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['appointment', 'dentist']);
  expect(screen.queryByRole('button', { name: /dentist/ })).toBeNull();
  fireEvent.click(summary);
  expect(opened).toHaveBeenCalledWith('s1');
});
