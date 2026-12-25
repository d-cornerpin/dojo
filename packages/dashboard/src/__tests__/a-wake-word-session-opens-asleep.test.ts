// With a wake word on, a new session shows that it is asleep, not that it is listening.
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

describe('a session that opens asleep', () => {
  it('stays shown as asleep once the microphone is ready', async () => {
    const client = new VoiceClient({ agentId: 'a1' });
    const starting = client.start();
    await vi.waitFor(() => expect(fake.sockets[0]?.onmessage).toBeTruthy());
    fake.sockets[0].says('voice:state', { state: 'passive' });
    await starting;
    expect(client.state).toBe('passive');
  });
});
