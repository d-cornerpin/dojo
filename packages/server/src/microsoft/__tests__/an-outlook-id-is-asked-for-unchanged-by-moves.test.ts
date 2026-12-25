// Every Graph call asks for ids that stay the same when a mail is moved, the parts of a batch included, so a reply that
// waits still finds its mail.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../auth.js', () => ({ getValidAccessTokenForAccount: async () => 'token' }));
vi.mock('../activity-log.js', () => ({ logMicrosoftActivity: () => {} }));

import { moveToFolder } from '../outlook-conversation.js';

const PREFER = 'IdType="ImmutableId"';

describe('an Outlook call', () => {
  it('asks for immutable ids, also inside a batch', async () => {
    const calls: Array<{ url: string; prefer: string; body?: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { headers: Record<string, string>; body?: string }) => {
      calls.push({ url, prefer: init.headers.Prefer, body: init.body });
      const data = url.endsWith('$batch') ? { responses: [{ id: '1', status: 201 }] } : { id: 'another', value: [{ id: 'AA', parentFolderId: 'inbox' }] };
      return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    }));
    await moveToFolder({ conversation_id: 'cv', folder_id: 'some-folder' }, { agentId: 'a', agentName: 'A', slot: 'agent' });
    vi.unstubAllGlobals();
    expect(calls.every((c) => c.prefer.includes(PREFER))).toBe(true);
    const batch = JSON.parse(calls.find((c) => c.url.endsWith('$batch'))!.body!) as { requests: Array<{ headers: Record<string, string> }> };
    expect(batch.requests.map((r) => r.headers.Prefer)).toEqual([PREFER]);
  });
});
