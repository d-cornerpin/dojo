// A voice session belongs to the agent on screen and runs with the Settings saved now.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const made = vi.hoisted(() => ({ clients: [] as Array<{ agentId: string; stops: number; bargeInEnabled: boolean }>, saved: {} as Record<string, string> }));
vi.mock('../lib/voice/voice-client', () => ({
  VoiceClient: class {
    stops = 0;
    constructor(opts: object) { Object.assign(this, opts); made.clients.push(this as never); }
    on() {}
    async start() {}
    async stop() { this.stops += 1; }
  },
}));
vi.mock('../lib/api', () => ({
  getSetting: vi.fn(async (k: string) => ({ ok: true, data: { value: made.saved[k] ?? '' } })),
  getVoiceModels: vi.fn(async () => ({ ok: true, data: { missing: [] } })),
}));

import * as api from '../lib/api';
import { useVoiceMode, invalidateSavedVoiceSettings } from '../hooks/useVoiceMode';

beforeEach(() => { made.clients.length = 0; made.saved = {}; invalidateSavedVoiceSettings(); });

describe('a voice client already built', () => {
  it('is stopped when another agent comes on screen', async () => {
    const { result, rerender } = renderHook(({ agentId }) => useVoiceMode({ agentId }), { initialProps: { agentId: 'a1' } });
    await act(() => result.current.toggle());
    rerender({ agentId: 'a2' });
    expect(made.clients[0].stops).toBe(1);
    await act(() => result.current.toggle());
    expect(made.clients[1].agentId).toBe('a2');
  });

  it('takes a setting saved since it was built at its next start', async () => {
    const { result } = renderHook(() => useVoiceMode({ agentId: 'a1' }));
    await act(() => result.current.toggle());
    expect(made.clients[0].bargeInEnabled).toBe(false);
    made.saved['voice.barge_in_enabled'] = 'true';
    invalidateSavedVoiceSettings();
    await act(() => result.current.toggle());
    expect(made.clients).toHaveLength(1);
    expect(made.clients[0].bargeInEnabled).toBe(true);
  });
});

describe('a first-time setup asked for on one agent', () => {
  it('is dropped when another agent comes on screen', async () => {
    vi.mocked(api.getVoiceModels).mockResolvedValueOnce({ ok: true, data: { missing: [{}] } } as never);
    const { result, rerender } = renderHook(({ agentId }) => useVoiceMode({ agentId }), { initialProps: { agentId: 'a1' } });
    await act(() => result.current.toggle());
    expect(result.current.setupNeeded).toBe(true);
    rerender({ agentId: 'a2' });
    expect(result.current.setupNeeded).toBe(false);
    expect(made.clients).toEqual([]);
  });
});
