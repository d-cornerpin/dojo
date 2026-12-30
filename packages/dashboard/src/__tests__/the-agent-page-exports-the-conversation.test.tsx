// THE AGENT PAGE'S EXPORT: an agent's page offers "Export conversation". Pressing it hands the
// API's blob to the browser under the API's filename; a failed answer saves nothing.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../lib/save-file', () => ({ saveBlobAs: vi.fn() }));
const toast = vi.hoisted(() => ({ calls: [] as Array<{ level: string; message: string }> }));
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  toast.calls = stub.calls;
  return { useToast: () => stub.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: unknown }) => children };
});

import * as api from '../lib/api';
import { saveBlobAs } from '../lib/save-file';
import { AgentConfigPanel } from '../pages/AgentConfigPanel';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';

const detail = (id: string, name: string) => ({
  ok: true, data: { id, name, classification: 'worker', status: 'idle', modelId: 'auto', inFlight: { turn: 0, background: 0 } },
});

const tree = () => (
  <MemoryRouter initialEntries={['/agents/a']}>
    <ActiveAgentProvider>
      <Routes><Route path="agents/:id" element={<AgentConfigPanel />} /></Routes>
    </ActiveAgentProvider>
  </MemoryRouter>
);

afterEach(() => { vi.resetAllMocks(); });

describe('the agent page exports the conversation', () => {
  it('pressing Export conversation hands the API blob to the browser under the API filename', async () => {
    vi.mocked(api).getAgent.mockImplementation((async () => detail('a', 'Config-One')) as unknown as typeof api.getAgent);
    const blob = new Blob(['hello']);
    vi.mocked(api).exportConversation.mockImplementation(async () => ({ ok: true, blob, filename: 'Config-One.txt' }));
    render(tree());
    const button = await screen.findByText('Export conversation');
    await act(async () => { button.click(); await Promise.resolve(); });
    await waitFor(() => expect(saveBlobAs).toHaveBeenCalledWith(blob, 'Config-One.txt'));
    expect(api.exportConversation).toHaveBeenCalledWith('a');
  });

  it('a failed answer saves nothing', async () => {
    vi.mocked(api).getAgent.mockImplementation((async () => detail('a', 'Config-One')) as unknown as typeof api.getAgent);
    vi.mocked(api).exportConversation.mockImplementation(async () => ({ ok: false, error: 'Agent not found' }));
    render(tree());
    const button = await screen.findByText('Export conversation');
    await act(async () => { button.click(); await Promise.resolve(); });
    await waitFor(() => expect(toast.calls).toContainEqual({ level: 'error', message: 'Agent not found' }));
    expect(saveBlobAs).not.toHaveBeenCalled();
  });
});
