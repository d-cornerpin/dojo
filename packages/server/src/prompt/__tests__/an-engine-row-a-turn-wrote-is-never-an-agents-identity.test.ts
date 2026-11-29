// An agent with no charter on its row reads its identity from its earliest own system row. A row a turn wrote (the
// mid-turn steer, the routing line) is never that identity: the charter behind it is read, or the synthesized one.
import { describe, it, expect, beforeAll } from 'vitest';
import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { insertMessage } from '../../memory/message-store.js';
import { getSoulContent } from '../assembler.js';

const STEER = '[System] While you are working, the owner also sent: "stop". Do NOT answer it in this turn.';
const ROUTED = '[Reply routed via iMessage to the owner]';
const CHARTER = 'You are Ledger, a worker that reconciles the north dock manifests line by line.';
const system = (agentId: string, content: string, turnNumber?: number): void => { insertMessage({ agentId, role: 'system', content, turnNumber } as Parameters<typeof insertMessage>[0]); };

beforeAll(() => {
  runMigrations();
  for (const id of ['ledger', 'courier']) getDb().prepare("INSERT INTO agents (id, name, status, classification) VALUES (?, ?, 'idle', 'apprentice')").run(id, id === 'ledger' ? 'Ledger' : 'Courier');
});

describe('an engine row a turn wrote is never an agent\'s identity', () => {
  it('a steer and a routing line ahead of the charter row: the charter is the identity', () => {
    system('ledger', STEER, 3);
    system('ledger', ROUTED, 3);
    system('ledger', CHARTER);
    const soul = getSoulContent('ledger');
    expect(soul).toContain(CHARTER);
    expect(soul).not.toContain('While you are working');
  });

  it('with no charter row at all, the synthesized identity stands, not the steer', () => {
    system('courier', STEER, 5);
    const soul = getSoulContent('courier');
    expect(soul).toContain('You are **Courier**');
    expect(soul).not.toContain('While you are working');
  });
});
