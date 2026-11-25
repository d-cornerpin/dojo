// When the screen that started a voice-model download goes away, the dashboard stops asking the server about it.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../lib/door', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/door');
  return { ...actual, request: vi.fn() };
});

import * as api from '../lib/api';
import { request } from '../lib/door';

afterEach(() => { vi.mocked(request).mockReset(); vi.useRealTimers(); });

describe('a voice download whose screen closed', () => {
  it('makes no more requests once its signal is aborted', async () => {
    vi.useFakeTimers();
    vi.mocked(request).mockImplementation(async (_p: string, options?: RequestInit) => (options?.method === 'POST'
      ? { ok: true, data: { kind: 'kokoro', id: 'k' } }
      : { ok: true, data: { whisper: [], kokoro: { installed: false }, moonshine: { installed: false } } }));
    const screen = new AbortController();
    const p = api.installVoiceModel('kokoro', 'k', screen.signal);
    await vi.advanceTimersByTimeAsync(4000);
    screen.abort();
    await vi.advanceTimersByTimeAsync(2000);
    const asked = vi.mocked(request).mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.mocked(request).mock.calls.length).toBe(asked);
    expect((await p).ok).toBe(false);
  });
});
