// CLOSING THE TOUR KEEPS THE PANEL OPEN.
//
// The tour renders in a portal into the stage, outside the panel. Escape and a
// tap on its dim area belong to the tour alone: it closes itself and the panel
// underneath stays where it was. With no dialog on screen the same Escape still
// steps the panel back to the chat.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => ({ ok: true, data: [] }))
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.getReach = vi.fn(async () => ({ ok: true, data: { channels: [], integrations: [] } }));
  stub.clearToken = vi.fn(() => undefined);
  return stub;
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return {
    useToast: () => stub.value,
    ToastProvider: ({ children }: { children: ReactElement }) => children,
  };
});

import * as api from '../lib/api';
import { AuthProvider } from '../hooks/useAuth';
import { Chat } from '../pages/Chat';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';
import { TourCard } from '../components/settings/TourCard';
import { ACTIVE_AGENT_STORAGE_KEY } from '../lib/active-agent-memory';

/** Prints the router's current path so a test can read where it landed. */
const PathPrinter = () => <div data-testid="path">{useLocation().pathname}</div>;

const path = () => screen.getByTestId('path').textContent;

const renderSettings = () => {
  vi.mocked(api).getAgent.mockImplementation((async (id: string) => ({
    ok: true, data: { id, name: id, status: 'idle', inFlight: { turn: 0, background: 0 } },
  })) as unknown as typeof api.getAgent);
  render(
    <MemoryRouter initialEntries={['/settings']}>
      <AuthProvider><OrbProvider><ActiveAgentProvider>
        <RightDockProvider><TechniqueSessionProvider>
          <Chat panel={{ content: <TourCard /> }} /><PathPrinter />
        </TechniqueSessionProvider></RightDockProvider>
      </ActiveAgentProvider></OrbProvider></AuthProvider>
    </MemoryRouter>,
  );
};

const openTour = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Show me around' }));
  return screen.getByRole('dialog', { name: 'How the dojo works' });
};

beforeEach(() => {
  resetFrames();
  vi.clearAllMocks();
  localStorage.removeItem(ACTIVE_AGENT_STORAGE_KEY);
});
afterEach(() => { localStorage.removeItem(ACTIVE_AGENT_STORAGE_KEY); vi.resetAllMocks(); });

describe('closing the tour keeps Settings open', () => {
  it('Escape closes the tour and leaves the path at /settings', async () => {
    renderSettings();
    await waitFor(() => expect(screen.queryByText('How the Dojo works')).not.toBeNull());
    openTour();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'How the dojo works' })).toBeNull();
    expect(path()).toBe('/settings');
  });

  it('a tap on the tour backdrop closes the tour and leaves the path at /settings', async () => {
    renderSettings();
    await waitFor(() => expect(screen.queryByText('How the Dojo works')).not.toBeNull());
    const dialog = openTour();
    fireEvent.pointerDown(dialog.parentElement as HTMLElement);
    expect(screen.queryByRole('dialog', { name: 'How the dojo works' })).toBeNull();
    expect(path()).toBe('/settings');
  });

  it('with no dialog open, Escape still steps back to the chat', async () => {
    renderSettings();
    await waitFor(() => expect(screen.queryByText('How the Dojo works')).not.toBeNull());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'How the dojo works' })).toBeNull();
    expect(path()).toBe('/');
  });
});