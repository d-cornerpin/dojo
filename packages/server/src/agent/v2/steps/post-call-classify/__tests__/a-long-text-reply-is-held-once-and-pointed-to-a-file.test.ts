// A reply to a text message longer than one long text is held once and pointed to a file: the answer goes
// in the file, the text stays a few lines. Written again as it is, the reply is sent as it is.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kit = { db: null as unknown };
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), insertMessageIfAbsent: vi.fn(), insertEngineEventIfAbsent: vi.fn(),
}));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'away' }));
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => kit.db }));

import { endTurn, fakeDb, modelSays, steered } from './post-call-kit.js';
import { fileHandoverWords, type TurnAddress } from '../../../turn-address.js';

/** Reply text of exactly `n` characters. */
const filler = 'Notes on the garden beds follow, with the plan for each row. ';
const textOf = (n: number): string => filler.repeat(Math.ceil(n / filler.length)).slice(0, n);
const LONG = textOf(2000);

/** The turn and the address of a person whose replies land on `channel` (dashboard turns are not routed). */
const toChannel = (channel: 'imessage' | 'sms' | 'email' | 'dashboard'): { over: Record<string, unknown>; turnCtx: Record<string, unknown> } => ({
  over: {
    isHumanContinuation: true, chosenConvKey: `${channel}:owner`,
    counterparty: { kind: 'user', relation: 'owner', channel, senderId: 'owner-handle', senderIsAgent: false },
  },
  turnCtx: { address: { kind: 'person', routed: channel !== 'dashboard', deliveryChannel: channel, senderId: 'owner-handle' } },
});

/** The long-text-reply steers fired by the end of an ending on `channel`: their contents. */
const longTextSteers = async (reply: string, channel: Parameters<typeof toChannel>[0]): Promise<string[]> => {
  const { over, turnCtx } = toChannel(channel);
  const out = await endTurn(reply, [], undefined, turnCtx, over);
  return out.state.steerQueue.fired.filter((e) => e.floor === 'long-text-reply').map((e) => e.content);
};

beforeEach(() => { kit.db = fakeDb; modelSays(null); });

describe('a long text reply is held once and pointed to a file', () => {
  it('a 2,000-character reply to a routed iMessage is held, and the steer sends the file in one imessage_send to the person', async () => {
    const { over, turnCtx } = toChannel('imessage');
    const out = await endTurn(LONG, [], undefined, turnCtx, over);
    expect(out.directive).toBe('continue');
    expect(steered(out)).toContain('long-text-reply');
    const steers = await longTextSteers(LONG, 'imessage');
    expect(steers).toHaveLength(1);
    expect(steers[0]).toContain('2000 characters');
    expect(steers[0]).toContain('file_write');
    expect(steers[0]).toContain('imessage_send to owner-handle');
    expect(steers[0]).toContain('attachments');
    expect(steers[0]).not.toContain('show_to_user');
    expect(steers[0]).toContain('nobody has received this reply');
    expect(steers[0]).toContain('Write the same reply again and it is sent as it is.');
    expect(steers[0].split('[').length).toBe(steers[0].split(']').length);
  });

  it('the same reply on SMS is held, and the steer names share_file', async () => {
    const steers = await longTextSteers(LONG, 'sms');
    expect(steers).toHaveLength(1);
    expect(steers[0]).toContain('2000 characters');
    expect(steers[0]).toContain('give its link from share_file');
  });

  it('the handover words for a dashboard address, or no address, send the path', () => {
    const dashboard = toChannel('dashboard').turnCtx.address as TurnAddress;
    expect(fileHandoverWords(dashboard)).toBe('send the path. ');
    expect(fileHandoverWords(undefined)).toBe('send the path. ');
  });

  it('the handover words for an email address give a link, never a path', () => {
    expect(fileHandoverWords(toChannel('email').turnCtx.address as TurnAddress)).toBe('give its link from share_file. ');
  });

  it('the same reply on the next pass of the same turn goes: the floor steered once', async () => {
    const { over, turnCtx } = toChannel('imessage');
    const first = await endTurn(LONG, [], undefined, turnCtx, over);
    expect(steered(first)).toContain('long-text-reply');
    const again = await endTurn(LONG, [], first.state.steerQueue, turnCtx, over);
    // The latch holds: no second steer fires, so the reply written again is not held again.
    expect(again.state.steerQueue.fired.filter((e) => e.floor === 'long-text-reply')).toHaveLength(1);
  });

  it('the same reply on a dashboard turn goes at once', async () => {
    const { over, turnCtx } = toChannel('dashboard');
    expect(steered(await endTurn(LONG, [], undefined, turnCtx, over))).not.toContain('long-text-reply');
  });

  it('a 1,400-character iMessage reply is one long text: it goes', async () => {
    expect(await longTextSteers(textOf(1400), 'imessage')).toEqual([]);
  });

  it('a 5,000-character reply to an email goes at once: this floor is for texts', async () => {
    expect(await longTextSteers(textOf(5000), 'email')).toEqual([]);
  });

  it('a long reply riding with a tool call is not held', async () => {
    const { over, turnCtx } = toChannel('imessage');
    const out = await endTurn(LONG, [], undefined, turnCtx, {
      ...over,
      result: { content: LONG, toolCalls: [{ id: 'tc-1', name: 'file_write', arguments: { path: 'garden-notes.md' } }], inputTokens: 10, outputTokens: 5, stopReason: 'tool_use' },
    });
    expect(steered(out)).not.toContain('long-text-reply');
  });
});
