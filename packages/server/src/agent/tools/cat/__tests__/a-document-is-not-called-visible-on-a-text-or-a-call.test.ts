// A tool that opens a document in the canvas says the person can see it only when the reply stays in the dashboard;
// on a text or a call it says they may not, and how to give it to them.

import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN } from '../../__tests__/scratch-dojo.js';
import type { InboundChannel } from '../../../v2/inbound-channel.js';

vi.mock('../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('canvas-seen');
const { openTurnContext } = await import('../../../turn-context.js');
const { computeTurnAddress } = await import('../../../v2/turn-address.js');

const askedBy = (channel: InboundChannel): void => {
  openTurnContext(MAIN).address = computeTurnAddress({
    counterparty: { kind: 'user', name: 'the owner', relation: 'owner', channel: channel ?? 'dashboard', senderId: null, threadId: null } as never,
    isEngineTurn: false, isNotificationTurn: false, inboundChannel: channel, inboundContext: null, autoRoutes: true,
  });
};
// One new document a tool: a file the canvas already shows is refreshed without a word.
const calls = (name: string): Array<[string, Record<string, unknown>]> => [
  ['file_write', { path: `${home}/${name}.md`, content: '# Packing list\n- socks\n' }],
  ['canvas_render', { path: `${home}/${name}.md` }],
  ['pdf_create', { filename: name, content: [{ type: 'paragraph', text: 'socks' }] }],
  ['office_create_word_document', { filename: `${name}-doc`, content: [{ type: 'paragraph', text: 'socks' }] }],
];

describe('what a document result says about who sees it', () => {
  it.each(['sms', 'phone', 'email', 'imessage'] as const)('asked by %s: never that it is on their screen', async (channel) => {
    askedBy(channel);
    for (const [tool, args] of calls(channel)) {
      const answer = await text(MAIN, tool, args);
      expect(answer, tool).toContain('do not tell them it is on their screen');
      expect(answer, tool).not.toMatch(/can (now )?see it|tell them it is on the canvas/);
      // A web address is no use read aloud: on a call the owner is offered a text instead.
      if (channel === 'phone') expect(answer.split('dashboard open')[1], tool).toMatch(/offer to text it\.(?!.*share_file)/s);
    }
  });

  it.each(['dashboard', 'voice'] as const)('asked by %s: the person can see it, as before', async (channel) => {
    askedBy(channel);
    for (const [tool, args] of calls(channel)) expect(await text(MAIN, tool, args), tool).toMatch(/can (now )?see it/);
  });
});
