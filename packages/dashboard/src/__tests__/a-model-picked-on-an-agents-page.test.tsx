import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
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
import { AgentConfigPanel } from '../pages/AgentConfigPanel';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { Dojo3Notifications } from '../components/Dojo3Notifications';
import { ToastProvider } from '../hooks/useToast';

const detail = (modelId: string) => ({
  ok: true, data: { id: 'a1', name: 'Kite', classification: 'ronin', status: 'idle', modelId, model: { name: modelId }, inFlight: { turn: 0, background: 0 } },
}) as never;
const picker = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Model' });

beforeEach(async () => {
  vi.mocked(api.getAgent).mockResolvedValue(detail('m-old'));
  render(
    <MemoryRouter initialEntries={['/agents/a1']}><ToastProvider><ActiveAgentProvider>
      <Routes><Route path="agents/:id" element={<AgentConfigPanel />} /></Routes>
      <Dojo3Notifications />
    </ActiveAgentProvider></ToastProvider></MemoryRouter>,
  );
  await waitFor(() => expect(picker().value).toBe('m-old'));
});

describe('a model picked on an agent\'s page', () => {
  it('refused: the reason shows and the old model stands', async () => {
    vi.mocked(api.updateAgentConfig).mockResolvedValue({ ok: false, error: 'That model is too small for an agent.' });
    fireEvent.change(picker(), { target: { value: 'auto' } });
    await screen.findByText('That model is too small for an agent.');
    expect(picker().value).toBe('m-old');
    expect(picker().disabled).toBe(false);
  });

  it('accepted: the pulldown is busy until the agent is read again', async () => {
    let answer!: (v: never) => void;
    vi.mocked(api.updateAgentConfig).mockResolvedValue({ ok: true, data: {} } as never);
    vi.mocked(api.getAgent).mockReturnValue(new Promise((r) => { answer = r; }));
    fireEvent.change(picker(), { target: { value: 'auto' } });
    await screen.findByText('Model updated');
    expect(picker().disabled).toBe(true);
    answer(detail('auto'));
    await waitFor(() => expect(picker().disabled).toBe(false));
    expect(picker().value).toBe('auto');
  });
});
