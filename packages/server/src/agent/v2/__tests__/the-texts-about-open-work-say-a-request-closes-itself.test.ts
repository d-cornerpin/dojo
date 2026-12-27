// What the main agent is sent about its open work on a real turn: the block beside the conversation and the tool that
// closes an item both say that a request closes by itself on its answer and that only a promise is closed by hand.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('../../__tests__/fixtures/provider-wire.js')).connectionModule());
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

import { bodyOf, db, useProviderWire, wire } from '../../__tests__/fixtures/provider-wire.js';
import { insertMessage } from '../../../memory/message-store.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { runV2Turn } from '../loop.js';

const AGENT = 'a-compatible';
useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

interface Sent { messages: Array<{ content: unknown }>; tools: Array<{ function: { name: string; description: string } }> }

describe('the texts about open work say what the engine does', () => {
  it('a request closes by itself on its answer; only a promise is closed with the tool', async () => {
    db.current!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(AGENT);
    db.current!.prepare('UPDATE agents SET always_loaded_tools = NULL WHERE id = ?').run(AGENT);   // the product's own set
    const said = insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', content: 'Send me the packing list.' }).id;
    db.current!.prepare(`INSERT INTO work (id, kind, agent_id, requester, requester_id, root_kind, root_id, state, intent, wakes, closes_thread, title, source_message_id, opened_at, updated_at, provenance)
      VALUES ('cmt:list', 'commitment', ?, 'owner', 'owner', 'message', ?, 'open', 'commitment', 1, 0, 'send the packing list', ?, ?, ?, 'live')`).run(AGENT, said, said, Date.now(), Date.now());
    expect((await submitUserMessage(AGENT, 'And how is the weather?')).ok).toBe(true);
    await runV2Turn(AGENT);

    const sent = wire.http.map((_, i) => bodyOf(i) as unknown as Sent).find((b) => b.tools?.length)!;
    const block = sent.messages.map((m) => JSON.stringify(m.content)).find((c) => c.includes('OPEN WORK'))!;
    expect(block).toContain('[cmt:list]');
    expect(block).toMatch(/OPEN WORK \([^)]*a request closes by itself on its answer; close only a promise/);

    const tool = sent.tools.find((t) => t.function.name === 'work_close_request')!.function.description;
    expect(tool).toMatch(/^Closes a promise from the OPEN WORK block/);
    expect(tool).toContain('A request closes by itself on its answer');
  }, 120_000);
});
