// The busy-ack log claims a line was sent, so it is written only once that line has really gone out.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';

const logged: string[] = [];
const runMock = vi.hoisted(() => vi.fn(async () => ''));
vi.mock('../../logger.js', async (orig) => {
  const actual = await orig<typeof import('../../logger.js')>();
  const line = (message: string, fields?: unknown): void => { logged.push(`${message} ${JSON.stringify(fields ?? {})}`); };
  return { ...actual, createLogger: () => ({ debug: () => {}, info: line, warn: line, error: line }) };
});
vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => null,
  runMessagesProgram: runMock,
}));
vi.mock('../../gateway/ws.js', async (orig) => ({ ...(await orig<typeof import('../../gateway/ws.js')>()), broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', async (orig) => ({
  ...(await orig<typeof import('../../agent/runtime.js')>()),
  getAgentRuntime: () => ({ handleMessage: vi.fn(async () => {}) }),
}));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { activeRuns, agentStartTimes } from '../../agent/shared-state.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { maybeSendBusyAck } from '../imessage-busy-line.js';

const OWNER = '+12025550198';
const AGENT = randomUUID();
const CONVERSATION = 'conv-busy-log';
const busyAckLines = (): string[] => logged.filter((l) => l.startsWith('Busy-ack sent'));
// Room for everything the background write starts (the line, the send, the telling) to settle.
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'main', 'working', '{}', 'sensei')").run(AGENT);
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)").run(JSON.stringify([
    { address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' },
  ]));
});
// A line is earned by a turn that has started a tool, and its start moves once per test so a replaced turn is distinct.
let turnSeq = 0;
beforeEach(() => {
  activeRuns.add(AGENT);
  agentStartTimes.set(AGENT, Date.now() + ++turnSeq * 60_000);
  openTurnContext(AGENT).anyToolStartedThisTurn = true;
});
afterEach(() => {
  activeRuns.delete(AGENT);
  agentStartTimes.delete(AGENT);
  endTurnContext(AGENT);
  logged.length = 0;
  runMock.mockClear();
});

describe('the busy-ack log is written only for a line that went', () => {
  it('a turn replaced before the line is written logs nothing and sends nothing', async () => {
    maybeSendBusyAck(AGENT, OWNER, CONVERSATION, ['hi']);
    agentStartTimes.set(AGENT, agentStartTimes.get(AGENT)! + 1_000_000);
    await settle();
    expect(busyAckLines()).toHaveLength(0);
    expect(runMock).not.toHaveBeenCalled();
  });

  it('a line that goes out logs exactly once, naming the sender by kind', async () => {
    maybeSendBusyAck(AGENT, OWNER, CONVERSATION, ['hi']);
    await vi.waitFor(() => expect(busyAckLines()).toHaveLength(1));
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(busyAckLines()[0]).toContain('"to":"the owner"');
    expect(busyAckLines()[0]).not.toContain(OWNER);
  });
});
