// The owner's messages come first: when he writes while the agent works on another person's request, that turn
// ends its stretch at the next step instead of at the end of its window. Another person waits behind his turn.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../db/migrations.js';
import { initState, advance } from '../v2/state.js';
import { insertMessage } from '../../memory/message-store.js';
import { turnWindow } from '../v2/steps/post-call-classify/job-turn-end.js';
import { openTurnContext, endTurnContext } from '../turn-context.js';
import { getWaitingHumanConversations } from '../v2/counterparty.js';
import { freshAgentsDb, testDb, HELPER } from './helpers/agent-requests.js';
import { ownerAsks } from './helpers/long-job.js';

beforeEach(() => { freshAgentsDb(runMigrations); endTurnContext(HELPER); });

const CONTACT = '+15555550123';
const tenStepsIn = () => advance(initState({ agentId: HELPER, turnNumber: 2, lastUserMessageContent: null } as unknown as Parameters<typeof initState>[0]), { loopCount: 10 });
const lastSeq = (): number => (testDb().prepare('SELECT MAX(seq) AS s FROM messages').get() as { s: number }).s;
const contactAsks = (id: string): void => insertMessage({
  id, agentId: HELPER, role: 'user', content: 'Can you sort the trip photos by day?', channel: 'imessage', senderId: CONTACT,
  inboundMeta: JSON.stringify({ channel: 'imessage', sender: CONTACT, relation: 'known_contact' }),
});
const serving = (owner: boolean): void => {
  const conv = getWaitingHumanConversations(HELPER).find((c) => c.owner === owner)!;
  const bag = openTurnContext(HELPER);
  bag.convKey = conv.key;
  bag.pickupSeq = lastSeq();
};

describe("the owner writing ends another person's stretch at the next step", () => {
  it("an approved person's turn ten steps in: the owner writes, and the window ends at once", async () => {
    contactAsks('c-1');
    serving(false);
    expect(turnWindow(tenStepsIn(), HELPER)).toBe('open');
    await ownerAsks('m-1', 'what is on my calendar today?');
    expect(turnWindow(tenStepsIn(), HELPER)).toBe('checkpoint');
  });

  it("the owner's turn ten steps in keeps its window when an approved person writes", async () => {
    await ownerAsks('m-1');
    serving(true);
    contactAsks('c-1');
    expect(turnWindow(tenStepsIn(), HELPER)).toBe('open');
  });
});
