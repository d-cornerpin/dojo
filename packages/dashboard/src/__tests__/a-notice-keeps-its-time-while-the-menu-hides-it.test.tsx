// Through the chat page: the orb opens the menu over the notices.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import { AuthProvider } from '../hooks/useAuth';
import { ToastProvider, useToast } from '../hooks/useToast';
import { Chat } from '../pages/Chat';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

const Say = () => {
  const toast = useToast();
  return <button type="button" onClick={() => toast.info('Two parcels moved.')}>say</button>;
};
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const menu = () => fireEvent.click(screen.getByRole('button', { name: 'Dojo menu' }));

beforeEach(() => { resetFrames(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('a notice under the open menu', () => {
  it('stands still, then runs out the time it had left', async () => {
    render(
      <MemoryRouter><AuthProvider><ToastProvider><OrbProvider><ActiveAgentProvider>
        <RightDockProvider><TechniqueSessionProvider><Say /><Chat /></TechniqueSessionProvider></RightDockProvider>
      </ActiveAgentProvider></OrbProvider></ToastProvider></AuthProvider></MemoryRouter>,
    );
    await wait(0);
    fireEvent.click(screen.getByText('say'));
    await wait(4_000);
    menu();
    await wait(60_000);
    menu();
    await wait(5_000);
    expect(screen.getByText('Two parcels moved.')).toBeTruthy();
    await wait(1_001);
    expect(screen.queryByText('Two parcels moved.')).toBeNull();
  });
});
