// A failed check of the remembered agent on page load (network blip, server restarting) keeps the
// selection and the device's memory of it, and retries when the socket reconnects (no clock); only a definite "not found" (or a
// successful answer saying the agent is gone) drops it. A failed read of the primary agent id is
// retried too, rather than treated as "there is no primary".
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../lib/api', () => ({
  getAgent: vi.fn(),
  getSetting: vi.fn(),
}));

const ws = vi.hoisted(() => ({ reconnectCount: 0 }));
vi.mock('../hooks/useWebSocket', () => ({
  useWebSocket: () => ({ subscribe: () => () => {}, isConnected: true, connectionStatus: 'connected', reconnectCount: ws.reconnectCount }),
}));

import * as api from '../lib/api';
import { ActiveAgentProvider, useActiveAgent } from '../components/ActiveAgentProvider';
import { ACTIVE_AGENT_STORAGE_KEY } from '../lib/active-agent-memory';

const getAgent = api.getAgent as unknown as ReturnType<typeof vi.fn>;
const getSetting = api.getSetting as unknown as ReturnType<typeof vi.fn>;

const Probe = () => {
  const a = useActiveAgent();
  return <div data-testid="id">{a.agentId}</div>;
};
const tree = () => <MemoryRouter><ActiveAgentProvider><Probe /></ActiveAgentProvider></MemoryRouter>;
const mount = () => render(tree());
const reconnect = async (r: ReturnType<typeof render>) => { ws.reconnectCount += 1; r.rerender(tree()); await settle(); };
// The clock moves, then every question asked has its answer on the page; an answer can lead to one more question.
const answered = () => act(async () => { await Promise.all([...getAgent.mock.results, ...getSetting.mock.results].map((r) => r.value)); });
const settle = async (ms = 0) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await answered();
  await answered();
};
const stored = () => localStorage.getItem(ACTIVE_AGENT_STORAGE_KEY);
const live = { ok: true, data: { id: 'a7', name: 'Dock Desk', status: 'idle', agentType: 'standard' } };

beforeEach(() => {
  vi.useFakeTimers();
  ws.reconnectCount = 0;
  localStorage.clear();
  localStorage.setItem(ACTIVE_AGENT_STORAGE_KEY, JSON.stringify({ id: 'a7', name: 'Dock Desk' }));
  getSetting.mockImplementation(async (key: string) => ({ ok: true, data: { key, value: key === 'primary_agent_id' ? 'p1' : 'Main' } }));
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe('verifying the remembered agent on load', () => {
  it('keeps the selection and the memory through a network failure, then confirms when the socket reconnects', async () => {
    getAgent.mockResolvedValueOnce({ ok: false, error: 'network' }).mockResolvedValue(live);
    const r = mount();
    await settle();
    expect(screen.getByTestId('id').textContent).toBe('a7');
    expect(stored()).not.toBeNull();
    await settle(600_000);
    expect(getAgent).toHaveBeenCalledTimes(1);   // no clock-driven retry
    await reconnect(r);
    expect(getAgent).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('id').textContent).toBe('a7');
    expect(stored()).not.toBeNull();
  });

  it('drops the selection when the server says the agent is not found', async () => {
    getAgent.mockResolvedValue({ ok: false, error: 'Agent not found', status: 404 });
    mount();
    await settle();
    expect(screen.getByTestId('id').textContent).toBe('p1');
    expect(stored()).toBeNull();
  });
});

describe('reading the primary agent id on load', () => {
  it('keeps asking on each reconnect instead of settling on "no primary" or giving up', async () => {
    localStorage.clear();
    getSetting.mockImplementation(async (key: string) => (key === 'primary_agent_id' ? { ok: false, error: 'network' } : { ok: true, data: { key, value: 'Main' } }));
    const r = mount();
    await settle();
    await reconnect(r);   // still down: the second read fails too
    getSetting.mockImplementation(async (key: string) => ({ ok: true, data: { key, value: key === 'primary_agent_id' ? 'p1' : 'Main' } }));
    await reconnect(r);
    expect(screen.getByTestId('id').textContent).toBe('p1');
  });
});
