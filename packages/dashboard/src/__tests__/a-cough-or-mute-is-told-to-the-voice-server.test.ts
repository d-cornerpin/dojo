// A cough, or a mute in mid-word, is told to the server, so it stops waiting for the rest of the words.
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

describe('speech that never becomes an utterance', () => {
  it('a cough is called off', async () => {
    const { client, socket } = await started();
    fake.options!.onSpeechStart();
    fake.options!.onVADMisfire();
    expect(socket.sent.slice(-2)).toEqual(['utterance_start', 'utterance_cancel']);
    expect(client.state).toBe('listening');
  });

  it('a mute in mid-word is called off', async () => {
    const { client, socket } = await started();
    fake.options!.onSpeechStart();
    await client.setMuted(true);
    expect(socket.sent.slice(-2)).toEqual(['utterance_start', 'utterance_cancel']);
    expect(client.state).toBe('listening');
  });
});
