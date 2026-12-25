// "Open in Tracker" names a project in the address; the board opens on it, or says it is gone.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { ToastProvider } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';
import { Tracker } from '../pages/Tracker';
import { projectPicker } from './helpers/tracker';

const open = () => render(
  <MemoryRouter initialEntries={['/tracker?project=p2']}>
    <ToastProvider><Dojo3Notifications /><Tracker /></ToastProvider>
  </MemoryRouter>,
);
const projects = () => vi.mocked(api).getProjects.mockResolvedValue({ ok: true, data: [{ id: 'p2', title: 'Beta', status: 'complete' }] } as never);

afterEach(() => { vi.clearAllMocks(); });

describe('the tracker opened with a project in the address', () => {
  it('shows that project, ended or not', async () => {
    projects();
    vi.mocked(api).getProject.mockResolvedValue({ ok: true, data: { id: 'p2' } } as never);
    open();
    await waitFor(() => expect(projectPicker().textContent).toContain('Beta'));
    expect(vi.mocked(api).getTasks).toHaveBeenLastCalledWith({ projectId: 'p2' });
  });

  it('says so when the project is gone and shows all projects', async () => {
    vi.mocked(api).getProject.mockResolvedValue({ ok: false, error: 'Project not found', status: 404 } as never);
    open();
    expect(await screen.findByText('That project no longer exists.')).toBeTruthy();
    await waitFor(() => expect(vi.mocked(api).getTasks).toHaveBeenLastCalledWith(undefined));
  });
});
