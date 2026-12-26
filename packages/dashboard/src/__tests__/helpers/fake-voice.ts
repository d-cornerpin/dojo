// A browser stand-in for the voice client: a detector whose callbacks the test fires, a socket that records what
// was sent, and an audio context that records which sounds were stopped. The test file mocks `vad-web`,
// `onnxruntime-web` and `lib/api` itself.
import { vi } from 'vitest';

type Callbacks = { onSpeechStart: () => void; onSpeechEnd: (audio: Float32Array) => void; onVADMisfire: () => void };

export const fake = {
  options: null as Callbacks | null,
  sockets: [] as FakeSocket[],
  stopped: 0,
};

export async function makeVad(options: unknown) {
  fake.options = options as Callbacks;
  return { destroy() {}, start: async () => {}, pause: async () => {} };
}

export class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  /** The same control frames, whole. */
  frames: unknown[] = [];
  binaryType = '';
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor() {
    fake.sockets.push(this);
    queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
  }
  send(data: unknown) {
    if (typeof data !== 'string') return;
    const frame = JSON.parse(data) as { type: string };
    this.sent.push(frame.type);
    this.frames.push(frame);
  }
  close() { this.readyState = 3; }
  /** A frame from the server. */
  says(type: string, more: object = {}) { this.onmessage?.({ data: JSON.stringify({ type, ...more }) }); }
}

class FakeAudioContext {
  state = 'running';
  currentTime = 0;
  destination = {};
  async resume() {}
  async suspend() {}
  createBuffer() { return {}; }
  async decodeAudioData() { return { duration: 30 }; }
  createBufferSource() { return { connect() {}, start() {}, stop() { fake.stopped += 1; }, onended: null, buffer: null }; }
}

export function installFakeVoice(): void {
  fake.options = null;
  fake.sockets.length = 0;
  fake.stopped = 0;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
}
