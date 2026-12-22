// The busy-ack log (a text arrived while the agent was mid-turn) names the sender by kind, never the address.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';

const logged: string[] = [];
vi.mock('../../logger.js', async (orig) => {
  const actual = await orig<typeof import('../../logger.js')>();
  const line = (message: string, fields?: unknown): void => { logged.push(`${message} ${JSON.stringify(fields ?? {})}`); };
  return { ...actual, createLogger: () => ({ debug: () => {}, info: line, warn: line, error: line }) };
});
vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => null,
  runMessagesProgram: vi.fn(async () => ''),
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
const FRIEND = '+12025550101';
const AGENT = randomUUID();
const CONVERSATION = 'conv-busy-log';
const busyAckLine = (): string => logged.filter((l) => l.startsWith('Busy-ack sent')).at(-1) ?? '';

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'main', 'working', '{}', 'sensei')").run(AGENT);
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)").run(JSON.stringify([
    { address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' },
    { address: FRIEND, name: 'Friend', is_primary: false, sharing_level: 'dont_overshare' },
  ]));
});
// The line is earned by a turn that has started a tool, never by its age: each test runs against such a turn.
beforeEach(() => {
  activeRuns.add(AGENT);
  agentStartTimes.set(AGENT, Date.now());
  openTurnContext(AGENT).anyToolStartedThisTurn = true;
});
afterEach(() => {
  activeRuns.delete(AGENT);
  agentStartTimes.delete(AGENT);
  endTurnContext(AGENT);
});

describe('the busy-ack log', () => {
  // The line is written once the send it names has come back, so the test waits for it.
  it('names the owner by kind and never writes the number', async () => {
    maybeSendBusyAck(AGENT, OWNER, CONVERSATION, ['hi']);
    await vi.waitFor(() => expect(busyAckLine()).toContain('the owner'));
    expect(busyAckLine()).not.toContain(OWNER);
  });
  it('names another approved sender by kind and never writes the number', async () => {
    maybeSendBusyAck(AGENT, FRIEND, CONVERSATION, ['hi']);
    await vi.waitFor(() => expect(busyAckLine()).toContain('an approved sender'));
    expect(busyAckLine()).not.toContain(FRIEND);
  });
});
