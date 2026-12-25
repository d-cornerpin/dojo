// A piece of the answer that finishes decoding after Stop belongs to the ended session and is dropped.
import { describe, it, expect, vi } from 'vitest';

vi.mock('@ricky0123/vad-web', () => ({ MicVAD: { new: async () => ({ destroy() {}, start: async () => {}, pause: async () => {} }) } }));
vi.mock('onnxruntime-web', () => ({ env: { wasm: {} } }));
vi.mock('../lib/api', () => ({ fetchUrl: vi.fn(), getToken: () => 'token' }));

const sockets: Array<{ onopen: (() => void) | null; onmessage: ((e: unknown) => void) | null }> = [];
class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  constructor() { sockets.push(this); queueMicrotask(() => this.onopen?.()); }
  send() {}
  close() {}
}

let decoded: (buffer: unknown) => void = () => {};
const played: unknown[] = [];
class FakeAudioContext {
  state = 'running';
  currentTime = 0;
  destination = {};
  async resume() {}
  async suspend() {}
  createBuffer() { return {}; }
  createBufferSource() {
    const source = { buffer: null as unknown, connect() {}, start: () => { played.push(source.buffer); }, stop() {} };
    return source;
  }
  decodeAudioData() { return new Promise((resolve) => { decoded = resolve; }); }
}

import { VoiceClient } from '../lib/voice/voice-client';

describe('stopping voice while a sound is still decoding', () => {
  it('never plays it', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('AudioContext', FakeAudioContext);
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    const client = new VoiceClient({ agentId: 'a1' });
    await client.start();
    played.length = 0;

    sockets[0].onmessage?.({ data: new ArrayBuffer(4) });
    await client.stop();
    const late = { duration: 1 };
    decoded(late);
    await new Promise((r) => setTimeout(r, 0));

    expect(played).toEqual([]);
  });
});
