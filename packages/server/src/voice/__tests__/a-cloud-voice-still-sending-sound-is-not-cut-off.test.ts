// A long reply in the cloud voice: the connection is closed only after ten seconds without sound, not ten
// seconds after the last words were sent.
import { describe, it, expect, vi, afterEach } from 'vitest';

let onMessage: (m: unknown) => void = () => {};
const socket = {
  on: (ev: string, h: (m: unknown) => void) => { if (ev === 'message') onMessage = h; },
  waitForOpen: async () => {}, sendPublish: () => {}, close: vi.fn(),
};
vi.mock('hume', () => ({ HumeClient: class { tts = { streamInput: { connect: async () => socket } }; } }));
vi.mock('../../config/loader.js', () => ({ getProviderCredential: () => 'stand-in-key' }));
vi.mock('../../costs/tracker.js', () => ({ recordCost: () => {} }));

const { HumeStreamSession } = await import('../hume-engine.js');

afterEach(() => { vi.useRealTimers(); });

describe('a cloud voice still sending sound', () => {
  it('is left open until it has been quiet for ten seconds', async () => {
    const session = new HumeStreamSession({ voiceId: 'v', agentId: 'agent-1' });
    await session.open();
    vi.useFakeTimers();
    const closing = session.close();
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(8_000);
      onMessage({ type: 'audio', audio: 'AQIDBA==', text: '', isLastChunk: false });
    }
    expect(socket.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    await closing;
    expect(socket.close).toHaveBeenCalledTimes(1);
  });
});
