// The server repeats a finished reply's end signal; a copy that lands during the next reply leaves it speaking.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fake, installFakeVoice, makeVad } from './helpers/fake-voice';

vi.mock('@ricky0123/vad-web', () => ({ MicVAD: { new: (opts: unknown) => makeVad(opts) } }));
vi.mock('../lib/api', () => ({ fetchUrl: vi.fn(), getToken: () => 'token' }));

import { VoiceClient } from '../lib/voice/voice-client';

beforeEach(installFakeVoice);
afterEach(() => vi.useRealTimers());

describe('a late end signal of an earlier reply', () => {
  it('does not turn the next reply into listening', async () => {
    const client = new VoiceClient({ agentId: 'a1' });
    await client.start();
    const socket = fake.sockets[0];
    vi.useFakeTimers();
    socket.says('voice:tts_start', { messageId: 'tts-1' });
    socket.says('voice:tts_end', { messageId: 'tts-1' });
    socket.says('voice:tts_start', { messageId: 'tts-2' });
    socket.says('voice:tts_end', { messageId: 'tts-1' });   // the repeat, after the next reply began
    await vi.advanceTimersByTimeAsync(2000);
    expect(client.state).toBe('speaking');
    socket.says('voice:tts_end', { messageId: 'tts-2' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(client.state).toBe('listening');
    await client.stop();
  });
});
