// A reply that leaves the dashboard never gains a download link to the Dojo's database, even when the main agent
// wrote to the database file during the turn; an ordinary written file still gets its link.

import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { scratchDojo, MAIN } from '../../../../tools/__tests__/scratch-dojo.js';

vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, run } = await scratchDojo('backstop-db');
const { asTurn } = await import('../../../../turn-context.js');
const { appendUndeliveredLinks } = await import('../link-backstop.js');
const { initState, advance } = await import('../../../state.js');

async function replyAfterAppending(file: string, turnNumber: number): Promise<string> {
  await asTurn(MAIN, { turnNumber, root: null, convKey: null }, () => run(MAIN, 'file_append', { path: file, content: '' }));
  const state = advance(initState({
    agentId: MAIN, contextWindow: 200_000, isAutoRouted: false, configuredModelId: 'test', turnNumber, triggeredByIMessage: true,
    triggeredByA2AReplyIntent: null, lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: 'imessage', inboundContext: null,
  }), { lastAssistantTextForIM: 'Done.' });
  const ctx = { agentId: MAIN, turnNumber, broadcast: () => {} } as never;
  return (await appendUndeliveredLinks(state, ctx, 'imessage', [])).lastAssistantTextForIM ?? '';
}

describe('a reply never carries a download link to the database', () => {
  it('the database file gets no link', async () => {
    expect(await replyAfterAppending(path.join(home, '.dojo', 'data', 'dojo.db'), 1)).toBe('Done.');
  });
  it('an ordinary written file still gets its link', async () => {
    expect(await replyAfterAppending(path.join(home, 'notes.txt'), 2)).toContain('Download:');
  });
});
