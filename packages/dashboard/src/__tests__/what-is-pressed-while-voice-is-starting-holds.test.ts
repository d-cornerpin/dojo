// End and Mute pressed while a voice session connects, or while Unmute opens the microphone, are honored once it is open; Mute shows at once.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fake = vi.hoisted(() => ({
  hold: null as Promise<void> | null,
  vads: [] as Array<{ started: number; paused: number }>,
  sockets: [] as Array<{ closed: boolean }>,
  tracks: [] as Array<{ enabled: boolean; stopped: boolean }>,
  opening: [] as Array<() => void>,
}));
vi.mock('@ricky0123/vad-web', () => ({
  MicVAD: {
    new: async () => {
      if (fake.hold) await fake.hold;
      const microphone = () => {
        const track = { enabled: true, stopped: false, stop() { this.stopped = true; } };
        fake.tracks.push(track);
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      };
      // Like the library: open once made, closed by pause, and a later start opens a new microphone after a wait.
      const vad = {
        started: 0, paused: 0, listening: true, _stream: microphone(),
        async start() {
          this.started += 1;
          if (this.listening) return;
          this.listening = true;
          await new Promise<void>((resolve) => { fake.opening.push(resolve); });
          this._stream = microphone();
        },
        async pause() {
          this.paused += 1;
          this.listening = false;
          this._stream.getTracks()[0].stop();
        },
        async destroy() { if (this.listening) await this.pause(); },
      };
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
  fake.tracks.length = 0;
  fake.opening.length = 0;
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

  it('Mute and Unmute in quick succession are told at once, the last press last', async () => {
    const client = new VoiceClient({ agentId: 'a1' });
    await client.start();
    let paused: () => void = () => {};
    Object.assign(fake.vads[0], { pause: () => new Promise<void>((resolve) => { paused = resolve; }) });
    const told: boolean[] = [];
    client.on('muted-change', (muted) => { told.push(muted); });
    const first = client.setMuted(true);
    expect(told).toEqual([true]);
    await client.setMuted(false);
    paused();
    await first;
    expect(told).toEqual([true, false]);
  });
});

describe('pressed while Unmute opens the microphone', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const heard = () => fake.tracks.filter((track) => track.enabled && !track.stopped).length;
  const unmuting = async () => {
    const client = new VoiceClient({ agentId: 'a1' });
    await client.start();
    await client.setMuted(true);
    expect(heard()).toBe(0);
    void client.setMuted(false);
    await settle();
    expect(fake.opening).toHaveLength(1);
    return client;
  };
  const opened = async () => { fake.opening[0](); await settle(); };

  it('left alone, it hears again', async () => {
    await unmuting();
    await opened();
    expect(heard()).toBe(1);
  });

  it('Mute closes it as soon as it is open', async () => {
    const client = await unmuting();
    void client.setMuted(true);
    await opened();
    expect(client.isMuted()).toBe(true);
    expect(fake.tracks.every((track) => track.stopped)).toBe(true);
  });

  it('End closes it as soon as it is open', async () => {
    const client = await unmuting();
    await client.stop();
    await opened();
    expect(client.state).toBe('idle');
    expect(fake.tracks.every((track) => track.stopped)).toBe(true);
  });

  it('on a phone it stays silent until the agent has finished speaking', async () => {
    const phone = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
    try {
      await unmuting();
      const say = (type: string, state?: string) => (fake.sockets[0] as unknown as { onmessage: (ev: { data: string }) => void })
        .onmessage({ data: JSON.stringify({ type, state }) });
      say('voice:tts_start');
      await opened();
      expect(heard()).toBe(0);
      say('voice:state', 'listening');
      expect(heard()).toBe(1);
    } finally { phone.mockRestore(); }
  });
});
