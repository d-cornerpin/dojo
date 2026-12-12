// The tour can be opened again from Settings → Dojo: the card offers the same
// nine-chapter tour setup offers at its end, one component behind both doors.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

// The permissive factory the smoke floor uses: every exported FUNCTION of the
// api answers { ok: true, data: [] } so the page mounts on its own terms.
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => ({ ok: true, data: [] }))
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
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

import { AuthProvider } from '../hooks/useAuth';
import { Settings } from '../pages/Settings';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

/** The shell App.tsx puts every page inside — same nesting as the smoke floor. */
const shell = (page: ReactElement) => (
  <MemoryRouter>
    <AuthProvider>
      <OrbProvider>
        <ActiveAgentProvider>
          <RightDockProvider>
            <TechniqueSessionProvider>
              {page}
            </TechniqueSessionProvider>
          </RightDockProvider>
        </ActiveAgentProvider>
      </OrbProvider>
    </AuthProvider>
  </MemoryRouter>
);

const openSettingsDojoTab = () =>
  render(shell(<Settings />));

describe('the tour opens from Settings', () => {
  it('the card offers a Show me around button', () => {
    openSettingsDojoTab();
    expect(screen.getByText('How the Dojo works')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show me around' })).toBeTruthy();
  });

  it('the button opens the tour dialog', () => {
    openSettingsDojoTab();
    fireEvent.click(screen.getByRole('button', { name: 'Show me around' }));
    expect(screen.getByRole('dialog', { name: 'How the dojo works' })).toBeTruthy();
  });

  it('Escape closes the tour again', () => {
    openSettingsDojoTab();
    fireEvent.click(screen.getByRole('button', { name: 'Show me around' }));
    expect(screen.getByRole('dialog', { name: 'How the dojo works' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'How the dojo works' })).toBeNull();
  });
});