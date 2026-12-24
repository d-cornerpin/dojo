// Verify with Claude Code: a provider's refusal arrives as an assistant message and is not a sign-in.
import { describe, it, expect, vi } from 'vitest';

const sdk = vi.hoisted(() => ({ messages: [] as unknown[] }));
(globalThis as { __scriptedAgentSdk?: unknown }).__scriptedAgentSdk = { query: async function* () { yield* sdk.messages; } };
vi.mock('node:child_process', async (orig) => ({ ...(await orig<Record<string, unknown>>()), execSync: () => '/usr/local/bin/claude' }));

import { configRouter } from '../config.js';

const verify = async (...messages: unknown[]): Promise<{ authenticated: boolean; error?: string }> => {
  sdk.messages = messages;
  const res = await configRouter.request('/agent-sdk/verify', { method: 'POST' });
  return ((await res.json()) as { data: { authenticated: boolean; error?: string } }).data;
};
const said = (text: string, error?: string) => ({ type: 'assistant', error, message: { content: [{ type: 'text', text }] } });

describe('the Claude sign-in check', () => {
  it('passes only on a real reply', async () => {
    expect(await verify(said('Please run /login', 'authentication_failed'))).toMatchObject({ authenticated: false, error: expect.stringContaining('Please run /login') });
    expect((await verify()).authenticated).toBe(false);
    expect((await verify(said('ok'))).authenticated).toBe(true);
  });
});
