// A MOONSHINE INSTALL WAITS FOR MOONSHINE, NOT FOR THE LOCAL VOICE. installVoiceModel polled
// `/voice/models` but only ever read the whisper entry or the local voice entry, so a
// moonshine install resolved the moment the local voice was on disk, or never resolved until
// the 15-minute timeout when it was not installed. The server is a scripted
// `request`; the poll cadence runs on fake timers.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let pollBody: Record<string, unknown> = {};

vi.mock('../lib/door', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/door');
  return { ...actual, request: vi.fn() };
});

import * as api from '../lib/api';
import { request } from '../lib/door';

beforeEach(() => {
  pollBody = { whisper: [], phonon: { installed: true }, moonshine: { installed: false } };
  vi.mocked(request).mockImplementation(async (path: string, options?: RequestInit) => {
    if (options?.method === 'POST') {
      return {
        ok: true,
        data: { kind: path.split('/')[3], id: decodeURIComponent(path.slice(path.lastIndexOf('/') + 1)) },
      };
    }
    return { ok: true, data: pollBody };
  });
});

afterEach(() => {
  vi.mocked(request).mockReset();
  vi.useRealTimers();
});

describe('installVoiceModel', () => {
  it('a moonshine install waits for the moonshine entry, not for the local voice', async () => {
    vi.useFakeTimers();
    const p = api.installVoiceModel('moonshine', 'moonshine-base');
    let settled = false;
    void p.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(1600);   // one poll: local voice on disk, moonshine still downloading
    expect(settled).toBe(false);
    pollBody = { ...pollBody, moonshine: { installed: true } };
    await vi.advanceTimersByTimeAsync(1600);   // the next poll sees moonshine on disk
    expect(await p).toEqual({ ok: true, data: { kind: 'moonshine', id: 'moonshine-base' } });
  });

  it('a local voice install still resolves after one poll', async () => {
    vi.useFakeTimers();
    pollBody = { whisper: [], phonon: { installed: true } };
    const p = api.installVoiceModel('phonon', 'gradium/phonon-31m-en');
    await vi.advanceTimersByTimeAsync(1600);
    expect(await p).toEqual({ ok: true, data: { kind: 'phonon', id: 'gradium/phonon-31m-en' } });
  });
});
