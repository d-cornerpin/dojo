// The session cookie signs the voice connection in: no stored token is asked for before it opens.
import { beforeEach, expect, it, vi } from 'vitest';
import { fake, installFakeVoice, makeVad } from './helpers/fake-voice';

vi.mock('@ricky0123/vad-web', () => ({ MicVAD: { new: (opts: unknown) => makeVad(opts) } }));

import { VoiceClient } from '../lib/voice/voice-client';

beforeEach(() => { localStorage.clear(); installFakeVoice(); });

it('opens without a stored token', async () => {
  const client = new VoiceClient({ agentId: 'a1' });
  await client.start();
  expect(fake.sockets).toHaveLength(1);
  expect(client.state).toBe('listening');
});
