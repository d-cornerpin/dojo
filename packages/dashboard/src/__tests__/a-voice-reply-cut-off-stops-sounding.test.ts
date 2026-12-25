// A reply the server cuts off (Stop, a newer prompt) stops sounding: the page drops what it had already been sent.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fake, installFakeVoice, makeVad } from './helpers/fake-voice';

vi.mock('@ricky0123/vad-web', () => ({ MicVAD: { new: (opts: unknown) => makeVad(opts) } }));
vi.mock('onnxruntime-web', () => ({ env: { wasm: {} } }));
vi.mock('../lib/api', () => ({ fetchUrl: vi.fn(), getToken: () => 'token' }));

import { VoiceClient } from '../lib/voice/voice-client';

beforeEach(installFakeVoice);

async function started() {
  const client = new VoiceClient({ agentId: 'a1' });
  await client.start();
  return { client, socket: fake.sockets[0] };
}

describe('a reply the server cuts off', () => {
  it('stops the sound already on the page', async () => {
    const { client, socket } = await started();
    socket.says('voice:tts_start');
    socket.onmessage?.({ data: new ArrayBuffer(8) });
    await new Promise((r) => setTimeout(r, 0));
    socket.says('voice:tts_end');                      // finished: the sound plays out
    expect(fake.stopped).toBe(0);
    socket.says('voice:tts_end', { interrupted: true });
    expect(fake.stopped).toBe(1);
    await client.stop();
  });
});
