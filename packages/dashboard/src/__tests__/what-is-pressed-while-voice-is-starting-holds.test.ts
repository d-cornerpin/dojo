// End and Mute pressed while a voice session is still connecting are honored when the start finishes.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fake = vi.hoisted(() => ({
  hold: null as Promise<void> | null,
  vads: [] as Array<{ started: number; paused: number }>,
  sockets: [] as Array<{ closed: boolean }>,
}));
vi.mock('@ricky0123/vad-web', () => ({
  MicVAD: {
    new: async () => {
      if (fake.hold) await fake.hold;
      const vad = { started: 0, paused: 0, destroy() {}, async start() { this.started += 1; }, async pause() { this.paused += 1; } };
      fake.vads.push(vad);
      return vad;
    },
  },
}));
vi.mock('onnxruntime-web', () => ({ env: { wasm: {} } }));
vi.mock('../lib/api', () => ({ fetchUrl: vi.fn(), getToken: () => 'token' }));

class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  closed = false;
  binaryType = '';
  onopen: (() => void) | null = null;
  constructor() {
    fake.sockets.push(this);
    queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
  }
  send() {}
  close() { this.closed = true; this.readyState = 3; }
}
class FakeAudioContext {
  state = 'running';
  currentTime = 0;
  destination = {};
  async resume() {}
  async suspend() {}
  createBuffer() { return {}; }
  createBufferSource() { return { connect() {}, start() {}, buffer: null }; }
}

import { VoiceClient } from '../lib/voice/voice-client';

beforeEach(() => {
  fake.hold = null;
  fake.vads.length = 0;
  fake.sockets.length = 0;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
});

describe('pressed while connecting', () => {
  it('End before the socket opens ends the session: no microphone, no error', async () => {
    const client = new VoiceClient({ agentId: 'a1' });
    const failed = vi.fn();
    client.on('error', failed);
    const started = client.start();
    await client.stop();
    await started;
    expect(client.state).toBe('idle');
    expect(fake.sockets[0].closed).toBe(true);
    expect(fake.vads).toHaveLength(0);
    expect(failed).not.toHaveBeenCalled();
  });

  it('Mute while the detector loads leaves the microphone paused', async () => {
    let open: () => void = () => {};
    fake.hold = new Promise<void>((resolve) => { open = resolve; });
    const client = new VoiceClient({ agentId: 'a1' });
    const started = client.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await client.setMuted(true);
    open();
    await started;
    expect(fake.vads[0]).toMatchObject({ started: 0, paused: 1 });
    expect(client.isMuted()).toBe(true);
  });
});
