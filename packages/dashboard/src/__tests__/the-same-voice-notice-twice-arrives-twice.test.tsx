// The same voice warning a second time is a new warning: it is handed on again, so it is shown again.
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const made = vi.hoisted(() => ({ notice: null as null | ((text: string) => void) }));
vi.mock('../lib/voice/voice-client', () => ({
  VoiceClient: class {
    on(event: string, fn: (text: string) => void) { if (event === 'notice') made.notice = fn; }
    async start() {}
    async stop() {}
  },
}));
vi.mock('../lib/api', () => ({
  getSetting: vi.fn(async () => ({ ok: true, data: { value: '' } })),
  getVoiceModels: vi.fn(async () => ({ ok: true, data: { missing: [] } })),
}));

import { useVoiceMode } from '../hooks/useVoiceMode';

describe('a voice notice', () => {
  it('that repeats is new each time', async () => {
    const { result } = renderHook(() => useVoiceMode({ agentId: 'a1' }));
    await act(async () => { await result.current.toggle(); });
    act(() => made.notice!('Please say it again.'));
    const first = result.current.notice;
    act(() => made.notice!('Please say it again.'));
    expect(result.current.notice).not.toBe(first);
    expect(result.current.notice).toEqual({ text: 'Please say it again.' });
  });
});
