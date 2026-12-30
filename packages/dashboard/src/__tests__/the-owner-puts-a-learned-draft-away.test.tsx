// A learned draft shows what it was learned from and which technique does nearly the same job; the owner can put it
// away and bring it back. A technique worth a look carries its reason.
import { it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactElement } from 'react';
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  const pinned = fakeUseWebSocket();
  return { useWebSocket: () => pinned, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
import * as api from '../lib/api';
import { Techniques } from '../pages/Techniques';
import { TechniqueDetail } from '../pages/TechniqueDetail';
import { ToastProvider } from '../hooks/useToast';

const row = (id: string, name: string, state: string, learnedFrom: string | null) => ({
  id, name, description: null, state, learnedFrom, importedFrom: null, tags: [], authorAgentName: null, enabled: true, pinned: false,
  usageCount: 0, lastUsedAt: null, publishedAt: null, buildProjectId: null, version: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});
let draft = row('d', 'Compare invoices', 'draft', 'batch');
let differs: { differs?: string } = {};
beforeEach(() => {
  differs = {};
  draft = row('d', 'Compare invoices', 'draft', 'batch');
  vi.mocked(api).request.mockImplementation((async (path: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PUT') draft = { ...draft, ...JSON.parse(init.body!) };
    if (path === '/techniques/attention') return { ok: true, data: { old: 'Not used for 150 days.' } };
    if (path === '/techniques/d') return { ok: true, data: { ...draft, instructions: 'Match by number', files: [], reviewRevision: 'r',
      learnedItems: [{ kind: 'lesson', taskId: 't', text: 'Use the delivery date' }], sameJob: [{ id: 'old', name: 'Monthly invoices', state: 'published', ...differs }] } };
    return { ok: true, data: [draft, row('old', 'Monthly invoices', 'published', null)] };
  }) as never);
});
const choose = (value: string) => fireEvent.change(screen.getByLabelText('Technique source'), { target: { value } });

it('shows the evidence and the near twin; put away it leaves the list, and it can be brought back', async () => {
  render(<ToastProvider><MemoryRouter initialEntries={['/techniques/d']}><Routes>
    <Route path="/techniques" element={<Techniques />} /><Route path="/techniques/:id" element={<TechniqueDetail />} />
  </Routes></MemoryRouter></ToastProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Review draft' }));
  expect(screen.getByText('Lesson: Use the delivery date')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Monthly invoices' })).toBeTruthy();
  expect(screen.getByText(/does not learn this again until you bring it back, delete it, or save another/)).toBeTruthy();
  expect(screen.getByText(/^About 3 words\./)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Put away' }));

  expect(await screen.findByText('Not used for 150 days.')).toBeTruthy();
  expect(await screen.findByText('Monthly invoices')).toBeTruthy();
  expect(screen.queryByText('Compare invoices')).toBeNull();
  choose('attention');
  expect(screen.getByText('Monthly invoices')).toBeTruthy();
  choose('archived');
  expect(screen.queryByText('Monthly invoices')).toBeNull();

  fireEvent.click(screen.getByText('Compare invoices'));
  fireEvent.click(await screen.findByRole('button', { name: 'Review draft' }));
  fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Put away' })).toBeTruthy());
  expect(draft.state).toBe('draft');
});

it.each([['This draft leaves refunds out.', 1], [undefined, 0]])('says where the draft differs from the near twin only when that is known: %s', async (how, times) => {
  differs = { differs: how };
  render(<ToastProvider><MemoryRouter initialEntries={['/techniques/d']}><Routes><Route path="/techniques/:id" element={<TechniqueDetail />} /></Routes></MemoryRouter></ToastProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Review draft' }));
  expect(screen.queryAllByText('Differs from "Monthly invoices", as first drafted: This draft leaves refunds out.')).toHaveLength(times);
  expect(screen.queryAllByText(/Differs from/)).toHaveLength(times);
});
