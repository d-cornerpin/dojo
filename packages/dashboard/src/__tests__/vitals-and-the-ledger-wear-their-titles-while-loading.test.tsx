// A page still reading already says which page it is.
import { it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {}, () => new Promise(() => undefined));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import { Health } from '../pages/Health';
import { Costs } from '../pages/Costs';

it.each([['Vitals', Health], ['Ledger', Costs]])('%s', (title, Page) => {
  render(<MemoryRouter><Page /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: title })).toBeTruthy();
});
