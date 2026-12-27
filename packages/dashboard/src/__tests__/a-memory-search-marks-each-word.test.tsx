// A search of several words marks each one in the result; only a summary, which opens, is a button.
import { afterEach, it, expect, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { MemorySearch } from '../components/MemorySearch';

afterEach(cleanup);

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

it.each([['TV', 'the tv is new', ['tv']], ['is it', 'What is it? It is.', ['is it']], ['C+', 'a C+ in maths', ['C+']]])(
  'marks a short search as a whole, as it was looked for: %s', async (typed, snippet, marked) => {
    vi.mocked(api.getEmbeddingStatus).mockResolvedValue({ ok: false, error: 'offline' } as never);
    vi.mocked(api.searchMemory).mockResolvedValue({ ok: true, data: [{ id: 'm1', type: 'message', snippet, timestamp: '', tokenCount: 1 }] } as never);
    const { container } = render(<MemorySearch agentId="a" onSelectResult={() => {}} />);
    fireEvent.change(screen.getByLabelText('Search memory'), { target: { value: typed } });
    await screen.findByText('message');
    expect([...container.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(marked);
  });
