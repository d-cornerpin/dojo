// ════════════════════════════════════════════════════════════════════════════
// THE CHAT SHOWS HOW FULL THE CONTEXT WINDOW IS - a slim gauge under the
// wordmark. It reads the gate's kept measure once (`windowPercent` on
// GET /agents/:id), follows live `agent:window` frames, and re-reads after a
// reconnect. It never measures a second time, and frames for other agents
// never move it. Nothing shows before the server has a measure.
// ════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';
import { resetFrames, emitFrame } from './helpers/frames';

// The permissive api factory the smoke floor uses: every exported FUNCTION
// answers `{ ok: true, data: [] }`, every exported constant stays real, so the
// gauge mounts on its own terms and the agent read is the only override here.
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

import * as api from '../lib/api';
import { ContextGauge } from '../components/ContextGauge';

const mocked = () => vi.mocked(api);

beforeEach(() => {
  resetFrames();
  mocked().getAgent.mockResolvedValue({ ok: true, data: { windowPercent: 42 } } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('the chat shows how full the context window is', () => {
  it('shows the kept percent with the fill that wide', async () => {
    const { container } = render(<ContextGauge agentId="a1" />);
    expect(await screen.findByText('42%')).toBeTruthy();
    const fill = container.querySelector('.bg-cp-teal') as HTMLElement | null;
    expect(fill, 'the fill carries the percent').toBeTruthy();
    expect(fill!.style.width).toBe('42%');
  });

  it('moves on this agent frame and ignores another agent frame', async () => {
    render(<ContextGauge agentId="a1" />);
    await screen.findByText('42%');

    act(() => emitFrame('agent:window', { agentId: 'a2', percent: 90 }));
    expect(screen.queryByText('90%'), 'a frame for another agent does not move it').toBeNull();
    expect(screen.getByText('42%')).toBeTruthy();

    act(() => emitFrame('agent:window', { agentId: 'a1', percent: 57 }));
    expect(await screen.findByText('57%')).toBeTruthy();
    expect(screen.queryByText('42%')).toBeNull();
  });

  it('shows nothing for the new agent until its read answers', async () => {
    const view = render(<ContextGauge agentId="a1" />);
    await screen.findByText('42%');

    mocked().getAgent.mockResolvedValue({ ok: false, error: 'x' } as never);
    view.rerender(<ContextGauge agentId="a2" />);
    await waitFor(() => expect(mocked().getAgent).toHaveBeenCalledWith('a2'));
    expect(screen.queryByText('42%'), 'the old agent percent is cleared').toBeNull();
  });

  it('reads again when the agent changes', async () => {
    const view = render(<ContextGauge agentId="a1" />);
    await screen.findByText('42%');

    view.rerender(<ContextGauge agentId="a2" />);
    await waitFor(() => expect(mocked().getAgent).toHaveBeenCalledWith('a2'));
  });

  it('names the summary point in the hover text', async () => {
    render(<ContextGauge agentId="a1" />);
    const gauge = await screen.findByTitle(/42% of this model/);
    expect(gauge.getAttribute('title')).toContain('96%');
  });

  it('renders nothing before the server has a measure', async () => {
    mocked().getAgent.mockResolvedValue({ ok: true, data: { windowPercent: null } } as never);
    const { container } = render(<ContextGauge agentId="a1" />);
    await waitFor(() => expect(mocked().getAgent).toHaveBeenCalledTimes(1));
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing when the read fails', async () => {
    mocked().getAgent.mockResolvedValue({ ok: false, error: 'x' } as never);
    const { container } = render(<ContextGauge agentId="a1" />);
    await waitFor(() => expect(mocked().getAgent).toHaveBeenCalledTimes(1));
    expect(container.innerHTML).toBe('');
  });

  it('opens its sentence to the keyboard', async () => {
    render(<ContextGauge agentId="a1" />);
    await screen.findByText('42%');
    const gauge = screen.getByRole('button', { name: /42% of this model/ });
    expect(screen.queryByText(/Older conversation is summarised/)).toBeNull();
    fireEvent.click(gauge);
    expect(await screen.findByText(/Older conversation is summarised/)).toBeTruthy();
    expect(gauge.getAttribute('aria-expanded')).toBe('true');
  });
});
