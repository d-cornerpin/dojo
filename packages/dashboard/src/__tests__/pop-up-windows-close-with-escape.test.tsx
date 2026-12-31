// ════════════════════════════════════════════════════════════════════════════
// EVERY POP-UP WINDOW CLOSES ON ESCAPE AND BEHAVES LIKE A DIALOG.
//
// Twelve windows across Tracker, Agents, Memory, ContactsPanel, ModelsTab,
// MigrationExport and ImportWizard each hand-rolled their own `fixed inset-0`
// backdrop. None of them listened for Escape, none said `role="dialog"` to a
// screen reader, and focus could wander out of the window into the page behind
// it. Only `DojoTutorial` had ever bothered.
//
// The fix is one shared frame, `components/ui`, and these clauses
// are its contract, unit-tested against the frame itself. The last clause
// proves the promise reaches a real window: the Tracker's create-project
// window, mounted exactly as the page mounts it, disappears on Escape.
// ════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

// The permissive factory `a-new-project-task-assignee-shows-the-truth.test.tsx`
// uses — every exported FUNCTION answers `{ ok: true, data: [] }`, every
// exported constant stays real — so the Tracker mounts on mocked doors.
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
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
import { Tracker } from '../pages/Tracker';
import { pickProject, projectPicker } from './helpers/tracker';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';
import { Dialog } from '../components/ui';

/** The shell `App.tsx` puts every page inside — same nesting as the smoke floor. */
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

const mocked = () => vi.mocked(api);

/** A minimal window with two focusable buttons, as any call site uses it. */
const window_ = (onClose: () => void, extra?: { locked?: boolean }) => (
  <Dialog onClose={onClose} title="Unit window" {...extra}>
    <button type="button">First</button>
    <button type="button">Last</button>
  </Dialog>
);

beforeEach(() => {
  resetFrames();
  mocked().getProjects.mockResolvedValue({ ok: true, data: [] } as never);
  mocked().getAgents.mockResolvedValue({
    ok: true,
    data: [{ id: 'a1', name: 'Helper', status: 'idle', agentType: 'standard' }],
  } as never);
  mocked().getTasks.mockResolvedValue({ ok: true, data: [] } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('Dialog', () => {
  it('Escape closes the window', () => {
    const onClose = vi.fn();
    render(window_(onClose));

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape does nothing while the window is locked', () => {
    const onClose = vi.fn();
    render(window_(onClose, { locked: true }));

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(onClose).not.toHaveBeenCalled();
  });

  it('the panel is a modal dialog with a name', () => {
    render(window_(vi.fn()));

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-label')).toBe('Unit window');
  });

  it('opening moves focus into the panel', () => {
    render(window_(vi.fn()));

    const dialog = screen.getByRole('dialog');
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }));
  });

  it('closing returns focus to whatever opened the window', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();

    const { unmount } = render(window_(vi.fn()));
    expect(document.activeElement).not.toBe(opener);

    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('Tab from the last focusable wraps to the window\'s close button', () => {
    render(window_(vi.fn()));
    const last = screen.getByRole('button', { name: 'Last' });
    last.focus();

    fireEvent.keyDown(last, { key: 'Tab' });

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });
});

describe('the Tracker create-project window', () => {
  it('Escape closes it', async () => {
    render(shell(<Tracker />));
    await waitFor(() => expect(projectPicker()).toBeTruthy());
    pickProject('New project');
    await screen.findByRole('heading', { name: 'New project' });

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'New project' })).toBeNull());
  });
});
