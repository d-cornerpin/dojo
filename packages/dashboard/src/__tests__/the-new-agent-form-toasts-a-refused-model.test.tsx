// The owner's rule: a refused model on the Recruit Agent form is told by toast, not by a red line in the form.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

const SENTENCE = 'big-local:9b needs about 6.4 GB of memory. Choose a smaller local model or a cloud model.';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getSetting: vi.fn(async () => ({ ok: true, data: { key: 'setting', value: '' } })),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
const toast = vi.hoisted(() => ({ calls: [] as Array<{ level: string; message: string }> }));
vi.mock('../hooks/useToast', () => {
  const record = (level: string) => (message: string) => { toast.calls.push({ level, message }); };
  const value = { toasts: [], addToast: () => {}, addActionToast: () => {}, removeToast: () => {}, removeToastByKey: () => {}, info: record('info'), success: record('success'), warning: record('warning'), error: record('error') };
  return { useToast: () => value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { Agents } from '../pages/Agents';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { AuthProvider } from '../hooks/useAuth';

beforeEach(() => {
  vi.clearAllMocks();
  toast.calls.length = 0;
  vi.mocked(api.createAgent).mockResolvedValue({ ok: false, error: SENTENCE } as never);
});

const openForm = async () => {
  render(<MemoryRouter><AuthProvider><ActiveAgentProvider><Agents /></ActiveAgentProvider></AuthProvider></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Recruit agent' }));
  fireEvent.change(screen.getByPlaceholderText('Agent name'), { target: { value: 'Researcher' } });
  fireEvent.change(screen.getByPlaceholderText('Instructions for the agent...'), { target: { value: 'Read the docs.' } });
};

describe('the new-agent form and a refused model', () => {
  it('toasts the server sentence and leaves no banner in the form', async () => {
    await openForm();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Recruit agent' }));
    await waitFor(() => expect(toast.calls).toContainEqual({ level: 'error', message: SENTENCE }));
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });
});
