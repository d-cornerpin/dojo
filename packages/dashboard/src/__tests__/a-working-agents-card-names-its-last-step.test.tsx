import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { AgentDetail } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function' ? vi.fn(async () => ({ ok: true, data: [] })) : actual[key];
  }
  return stub;
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { AgentCard } from '../components/AgentCard';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { AuthProvider } from '../hooks/useAuth';
import { emitFrame, resetFrames } from './helpers/frames';

const agent = (over: Partial<AgentDetail> = {}): AgentDetail => ({
  id: 'a1', name: 'Kite', modelId: 'auto', status: 'idle', config: { orbHue: 172 }, agentType: 'standard', classification: 'ronin',
  createdAt: '', updatedAt: '', model: null, messageCount: 0, uptime: 0, permissions: null, toolsPolicy: null, equippedTechniques: [],
  ...over,
} as unknown as AgentDetail);

beforeEach(() => {
  resetFrames();
  vi.mocked(api.getSetting).mockResolvedValue({ ok: true, data: { key: 'setting', value: '' } } as never);
});
afterEach(() => { vi.clearAllMocks(); });

const show = (a: AgentDetail) => render(
  <MemoryRouter><AuthProvider><ActiveAgentProvider>
    <AgentCard agent={a} models={[]} providerNameById={{}} onModelChanged={() => undefined} />
  </ActiveAgentProvider></AuthProvider></MemoryRouter>,
);

describe('a working agent card names its last step', () => {
  it('a tool frame for the working agent shows the line', () => {
    show(agent({ status: 'working' }));
    act(() => emitFrame('chat:tool_call', { agentId: 'a1', tool: 'web_search', args: {} }));
    expect(screen.getByText('Latest step: searched the web')).toBeTruthy();
  });
  it('a bookkeeping tool frame changes nothing', () => {
    show(agent({ status: 'working' }));
    act(() => emitFrame('chat:tool_call', { agentId: 'a1', tool: 'list_agents', args: {} }));
    expect(screen.queryByText(/Latest step/)).toBeNull();
  });
  it('a tool frame for another agent changes nothing', () => {
    show(agent({ status: 'working' }));
    act(() => emitFrame('chat:tool_call', { agentId: 'a2', tool: 'web_search', args: {} }));
    expect(screen.queryByText(/Latest step/)).toBeNull();
  });
  it('an idle status frame removes the line', () => {
    show(agent({ status: 'working' }));
    act(() => emitFrame('chat:tool_call', { agentId: 'a1', tool: 'web_search', args: {} }));
    expect(screen.getByText('Latest step: searched the web')).toBeTruthy();
    act(() => emitFrame('agent:status', { agentId: 'a1', status: 'idle' }));
    expect(screen.queryByText(/Latest step/)).toBeNull();
  });
  it('a stopping status frame removes the line at once', () => {
    show(agent({ status: 'working' }));
    act(() => emitFrame('chat:tool_call', { agentId: 'a1', tool: 'web_search', args: {} }));
    expect(screen.getByText('Latest step: searched the web')).toBeTruthy();
    act(() => emitFrame('agent:status', { agentId: 'a1', status: 'working', stopping: true }));
    expect(screen.queryByText(/Latest step/)).toBeNull();
  });
  it('an idle agent shows no line even after a tool frame for it', () => {
    show(agent({ status: 'idle' }));
    act(() => emitFrame('chat:tool_call', { agentId: 'a1', tool: 'web_search', args: {} }));
    expect(screen.queryByText(/Latest step/)).toBeNull();
  });
});
