// A reply that leaves the dashboard never gains a download link to the Dojo's database, even when the main agent
// wrote to the database file during the turn. A file that was only written gets its link in a reply to the owner; a
// contact gets a link only to a file the agent shared.

import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { scratchDojo, MAIN } from '../../../../tools/__tests__/scratch-dojo.js';

vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, run } = await scratchDojo('backstop-db');
const { asTurn } = await import('../../../../turn-context.js');
const { appendUndeliveredLinks } = await import('../link-backstop.js');
const { initState, advance } = await import('../../../state.js');

async function replyAfterAppending(file: string, turnNumber: number, relation = 'owner', share = false): Promise<string> {
  const inTurn = (tool: string, args: Record<string, unknown>) => asTurn(MAIN, { turnNumber, root: null, convKey: null }, () => run(MAIN, tool, args));
  await inTurn('file_append', { path: file, content: '' });
  if (share) await inTurn('share_file', { path: file });
  const state = advance(initState({
    agentId: MAIN, contextWindow: 200_000, isAutoRouted: false, configuredModelId: 'test', turnNumber,
    lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: 'imessage', inboundContext: null,
  }), { lastAssistantTextForIM: 'Done.' });
  const ctx = { agentId: MAIN, turnNumber, counterparty: { kind: 'user', relation }, broadcast: () => {} } as never;
  return (await appendUndeliveredLinks(state, ctx, 'imessage', [])).lastAssistantTextForIM ?? '';
}

describe('a reply never carries a download link to the database', () => {
  it('the database file gets no link', async () => {
    expect(await replyAfterAppending(path.join(home, '.dojo', 'data', 'dojo.db'), 1)).toBe('Done.');
  });
  it('an ordinary written file gets its link in a reply to the owner', async () => {
    expect(await replyAfterAppending(path.join(home, 'notes.txt'), 2)).toContain('Download:');
  });
  it('a contact gets no link to a file that was only written, and one to a file the agent shared', async () => {
    expect(await replyAfterAppending(path.join(home, 'notes.txt'), 3, 'known_contact')).toBe('Done.');
    expect(await replyAfterAppending(path.join(home, 'notes.txt'), 4, 'known_contact', true)).toContain('Download:');
  });
});
