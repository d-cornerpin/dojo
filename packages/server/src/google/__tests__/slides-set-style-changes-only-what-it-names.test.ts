// A style object changes the keys it names and keeps the rest of the deck's style.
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

const set = (style: string) => inCall('slides_set_style', async () => JSON.parse(await executeGoogleSlidesTool(
  'slides_set_style', { presentation_id: 'styled-deck', style }, 'agent-1', 'Agent')) as { style: Record<string, unknown> });

describe('slides_set_style', () => {
  it('a new accent on a dark deck leaves it dark', async () => {
    await set('clean_dark');
    const { style } = await set('{"accent_color":"#FF0000"}');
    expect(style).toMatchObject({ accent_color: '#FF0000', background_color: '#1A1A2E', body_color: '#E6E6E6' });
  });
});
