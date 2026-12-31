// A message with a saved password that is sent again for the same request after a restart is held once, as before the
// restart, whoever saved the login; the same call again goes. Real send tool, a stand-in `imsg`, a database on disk.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import path from 'node:path';
import { plantImsg } from '../../services/__tests__/imsg-stand-in.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

await import('../../agent/tools/cat/comms.js');   // first, so the send tool takes the bridge status above
const MAIN = 'agent-main';
const PERSON = '+12025550100';
const ROOT = { kind: 'ask' as const, id: 'm-1', sourceMessageId: 'm-1', conversationId: 'conv-1' };
const words = (password: string): string => `The gate opens with ${password} until noon.`;

/** The process ends and a new one starts: every module is loaded again, and boot recalls the logins. */
async function restart(): Promise<void> {
  (await import('../../db/connection.js')).closeDb();
  vi.resetModules();
  (await import('../../credentials/secret-fields.js')).recallHandedCredentials();
}

/** Turn `n`, serving the request, sends this for the first time. */
async function sends(n: number, message: string): Promise<void> {
  const { openTurnContext } = await import('../../agent/turn-context.js');
  const { turnRow } = await import('../../agent/v2/__tests__/helpers/live-turn.js');
  const { executeTool } = await import('../../agent/tools/index.js');
  const { toolResultOf } = await import('../../agent/tool-outcome.js');
  turnRow(MAIN, n, ROOT);
  Object.assign(openTurnContext(MAIN), { turnNumber: n, root: ROOT });
  expect(toolResultOf(await executeTool(MAIN, { id: `call-${n}`, name: 'imessage_send', arguments: { recipient: PERSON, message } })).isError).toBeFalsy();
}

/** What the same send is told on turn `n`, asked twice in that turn: null when it goes. */
async function sendsAgain(n: number, message: string): Promise<Array<string | null>> {
  const { turnRow } = await import('../../agent/v2/__tests__/helpers/live-turn.js');
  const { initState } = await import('../../agent/v2/state.js');
  const { runRefusalGates } = await import('../../agent/v2/steps/execute/refusal-gates.js');
  turnRow(MAIN, n, ROOT, true);
  const state = initState({ agentId: MAIN, turnNumber: n, lastUserMessageContent: null } as never);
  const ctx = { agentId: MAIN, turnNumber: n, turnCtx: { root: ROOT, turnNumber: n, refusedOnceSigs: new Set() }, result: { toolCalls: [] } };
  const ask = (): string | null => runRefusalGates(state as never, { id: `call-${n}`, name: 'imessage_send', arguments: { recipient: PERSON, message } } as never, ctx as never).refusal?.content ?? null;
  return [ask(), ask()];
}

beforeAll(async () => {
  process.env.PATH = `${path.dirname(plantImsg('exit 0'))}:${process.env.PATH}`;
  (await import('../../db/migrations.js')).runMigrations();
  const { getDb } = await import('../../db/connection.js');
  const db = getDb();
  db.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'main', 'idle', '{}')").run(MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)").run(JSON.stringify([PERSON]));
  db.prepare("INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id) VALUES ('conv-1', ?, 'imessage', 'imessage', ?)").run(MAIN, PERSON);
  db.prepare("INSERT INTO messages (id, agent_id, role, content, conversation_id) VALUES ('m-1', ?, 'user', 'a request', 'conv-1')").run(MAIN);
});

describe('after a restart a repeat with a saved password is recognised', () => {
  it.each([
    ['the agent itself', MAIN, 'zq9-made-up-own', 11],
    ['somebody else', null, 'zq9-made-up-other', 21],
  ])('saved by %s: held once, and the identical call goes', async (_who, savedBy, password, turn) => {
    const { addCredential } = await import('../../credentials/store.js');
    expect(addCredential(`gate-${turn}`, { password }, null, savedBy).ok).toBe(true);
    await sends(turn, words(password));
    await restart();
    const [first, second] = await sendsAgain(turn + 1, words(password));
    expect(first?.includes(`Turn ${turn} already sent this same message`)).toBe(true);
    expect(second).toBeNull();
  });
});
