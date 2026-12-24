// A new deck is shared with the owner and carries the size Google gave it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'node:path';
import { homeDir } from '../../home.js';
import { mintCallCapability, attachCallCapability, type ResourceGrant } from '../../agent/effects/capability.js';
import { runWithToolCallId } from '../../agent/turn-state.js';

const googleRead = vi.fn();
const googleWrite = vi.fn();
vi.mock('../client.js', () => ({
  googleRead: (...a: unknown[]) => googleRead(...a),
  googleWrite: (...a: unknown[]) => googleWrite(...a),
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: () => ({ account: { id: 'acct-1', email: 'agent@example.com' } }),
  getPrimaryGoogleAccount: () => ({ email: 'owner@example.com' }),
}));

const { executeGoogleSlidesTool } = await import('../tools-slides.js');

/** The per-call context that lets a tool write the style store. */
function inCall<T>(tool: string, body: () => Promise<T>): Promise<T> {
  const store = path.join(homeDir(), '.dojo', 'data', 'slides_styles.json');
  const grants: ResourceGrant[] = [
    { kind: 'fs_read', at: 'path', lexical: store, real: store },
    { kind: 'fs_write', at: 'path', lexical: store, real: store },
  ];
  return runWithToolCallId('agent-1', 'call-1', async () => {
    attachCallCapability(mintCallCapability({ agentId: 'agent-1', tool, callId: 'call-1', grants }));
    return body();
  });
}
beforeEach(() => {
  googleRead.mockReset();
  googleWrite.mockReset().mockResolvedValue({ ok: true, data: { replies: [] } });
});

describe('slides_create_presentation', () => {
  it('shares the deck and reports its real size', async () => {
    const size = { width: { magnitude: 9144000 }, height: { magnitude: 5143500 } };
    googleWrite.mockResolvedValue({ ok: true, data: { presentationId: 'deck-1', pageSize: size } });
    const out = await inCall('slides_create_presentation', () => executeGoogleSlidesTool(
      'slides_create_presentation', { title: 'Plan', width_pt: 300, height_pt: 300 }, 'agent-1', 'Agent'));
    expect(JSON.parse(out)).toMatchObject({ slide_width_pt: 720, slide_height_pt: 405, sharing: "Shared with the owner's account." });
    expect(googleWrite.mock.calls[0][2]).toEqual({ title: 'Plan' });
    expect(googleWrite.mock.calls[1][2]).toMatchObject({ emailAddress: 'owner@example.com', role: 'reader' });
  });
});
