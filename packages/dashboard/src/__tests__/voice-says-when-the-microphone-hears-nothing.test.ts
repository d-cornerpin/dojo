// When dashboard voice is listening but the microphone delivers pure silence for 5 seconds
// (muted at the Mac, or the wrong input), the client says so once per voice session via `notice`.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fake = vi.hoisted(() => ({
  options: null as null | { onFrameProcessed?: (probs: unknown, frame: Float32Array) => void },
  vads: [] as Array<{ destroyed: number }>,
  sockets: [] as Array<{ closed: boolean; readyState: number; sent: string[]; onclose: (() => void) | null; onmessage: ((e: unknown) => void) | null }>,
}));

vi.mock('@ricky0123/vad-web', () => ({
  MicVAD: {
    new: async (opts: unknown) => {
      fake.options = opts as { onFrameProcessed?: (probs: unknown, frame: Float32Array) => void };
      const vad = { destroyed: 0, destroy() { this.destroyed += 1; }, start: async () => {}, pause: async () => {} };
      fake.vads.push(vad);
      return vad;
    },
  },
}));
vi.mock('onnxruntime-web', () => ({ env: { wasm: {} } }));
vi.mock('../lib/api', () => ({ fetchUrl: vi.fn(), getToken: () => localStorage.getItem('dojo_token') }));

class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  closed = false;
  sent: string[] = [];
  binaryType = '';
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  constructor(public url: string) {
    fake.sockets.push(this);
    queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
  }
  send(data: unknown) { if (typeof data === 'string') this.sent.push(data); }
  close() { this.closed = true; this.readyState = 3; }
}

class FakeAudioContext {
  state = 'running';
  currentTime = 0;
  destination = {};
  async resume() {}
  async suspend() { this.state = 'suspended'; }
  createBuffer() { return {}; }
  createBufferSource() { return { connect() {}, start() {}, buffer: null }; }
}

import { VoiceClient } from '../lib/voice/voice-client';

const SILENCE_NOTE = "I can't hear anything. Check that the right microphone is selected and not muted.";
const probs = { isSpeech: 0, notSpeech: 1 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance'] });
  fake.options = null;
  fake.vads.length = 0;
  fake.sockets.length = 0;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  localStorage.setItem('dojo_token', 'token');
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
});

afterEach(() => {
  vi.useRealTimers();
});

// One frame ~every 32 ms, the rate the real VAD callback runs at.
function feedFrames(ms: number, value = 0): void {
  const frame = new Float32Array(512).fill(value);
  for (let t = 0; t < ms; t += 32) {
    vi.advanceTimersByTime(32);
    fake.options!.onFrameProcessed!(probs, frame);
  }
}

async function startListening(): Promise<VoiceClient> {
  const client = new VoiceClient({ agentId: 'a1' });
  await client.start();
  expect(client.state).toBe('listening');
  return client;
}

describe('when the microphone hears nothing', () => {
  it('five seconds of pure silence while listening says it once', async () => {
    const client = await startListening();
    const spy = vi.fn();
    client.on('notice', spy);
    feedFrames(5100);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(SILENCE_NOTE);
  });

  it('a loud frame resets the silence clock', async () => {
    const client = await startListening();
    const spy = vi.fn();
    client.on('notice', spy);
    feedFrames(4000);
    feedFrames(32, 0.05);
    feedFrames(4000);
    expect(spy).not.toHaveBeenCalled();
  });

  it('silence while muted says nothing', async () => {
    const client = await startListening();
    await client.setMuted(true);
    const spy = vi.fn();
    client.on('notice', spy);
    feedFrames(6000);
    expect(spy).not.toHaveBeenCalled();
  });

  it('silence while the agent speaks says nothing', async () => {
    const client = await startListening();
    fake.sockets[0].onmessage?.({ data: JSON.stringify({ type: 'voice:state', state: 'speaking' }) });
    expect(client.state).toBe('speaking');
    const spy = vi.fn();
    client.on('notice', spy);
    feedFrames(6000);
    expect(spy).not.toHaveBeenCalled();
  });

  it('a second silence in the same session still gives only one notice', async () => {
    const client = await startListening();
    const spy = vi.fn();
    client.on('notice', spy);
    feedFrames(6000);
    expect(spy).toHaveBeenCalledTimes(1);
    feedFrames(6000);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('a new session after a stop can say it again', async () => {
    const client = await startListening();
    const spy = vi.fn();
    client.on('notice', spy);
    feedFrames(6000);
    expect(spy).toHaveBeenCalledTimes(1);
    await client.stop();
    await client.start();
    expect(client.state).toBe('listening');
    feedFrames(6000);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
