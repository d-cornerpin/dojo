// A technique counts as used once per turn: every step that reaches the agent in a turn
// (use_technique, a technique_read section) is that one count, and never two. A weak
// "may be relevant" note and a read that errors count nothing.
// The real handlers, the real injector and the real store; faked: the embedding search and the agent's integrations.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const mockDb = { current: null as Database.Database | null };
// The match score each case asks for: 0.5 is a weak match, 0.9 a strong one.
const matchScore = vi.hoisted(() => ({ value: 0.5 }));
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../call-llm/receipt.js', () => ({ writeContextReceipt: () => undefined }));
vi.mock('../../../runtime.js', () => ({ enforceModelCapabilities: async () => ({ useTools: true }) }));
vi.mock('../../../../../memory/vector-search.js', () => ({ vectorSearchMany: async () => [{}], vectorSearch: async () => [{ sourceId: 't-summary', similarity: matchScore.value }] }));
vi.mock('../../../../../memory/integration-status-lane.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../memory/integration-status-lane.js')>()),
  usableIntegrationFamilies: async () => new Set<string>(),
}));

import { runMigrations } from '../../../../../db/migrations.js';
import { advance, initState } from '../../../state.js';
import { injectTechniqueAndGapHints } from '../technique-hints.js';
import { injectAndRecord, type PreCallInjectionInputs } from '../../call-llm/pre-call-injections.js';
import { openTurnContext, endTurnContext } from '../../../../turn-context.js';
import { techniqueHandlers } from '../../../../tools/cat/techniques.js';
import type { AssemblyContext } from '../../../../../prompt/registry/types.js';

const AGENT = randomUUID();
let dir = '';

beforeEach(() => {
  matchScore.value = 0.5;
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Helper', 'idle', '{}')").run(AGENT);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'technique-used-'));
  fs.writeFileSync(path.join(dir, 'TECHNIQUE.md'), '# Summary\nWrite three short paragraphs.\n');
  mockDb.current.prepare("INSERT INTO techniques (id, name, description, state, directory_path, enabled) VALUES ('t-summary', 'Weekly summary', 'Writes a weekly summary', 'published', ?, 1)").run(dir);
});
afterEach(() => { endTurnContext(AGENT); mockDb.current?.close(); mockDb.current = null; fs.rmSync(dir, { recursive: true, force: true }); });

function useTechnique(): Promise<{ content: string }> {
  return techniqueHandlers.use_technique({ agentId: AGENT, name: 'use_technique', args: { name: 't-summary' }, callId: 'c1', toolCall: {} as never });
}
function readSection(sectionName: string): Promise<{ content: string }> {
  return techniqueHandlers.technique_read({ agentId: AGENT, name: 'technique_read', args: { name: 't-summary', action: 'section', section_name: sectionName }, callId: 'c1', toolCall: {} as never });
}
function usageCount(): number {
  return (mockDb.current!.prepare("SELECT usage_count AS n FROM techniques WHERE id = 't-summary'").get() as { n: number }).n;
}
function usageRows(): number {
  return (mockDb.current!.prepare("SELECT COUNT(*) AS n FROM technique_usage WHERE technique_id = 't-summary'").get() as { n: number }).n;
}
type TestMessage = { role: string; content: string };
function callInputs(messages: TestMessage[], mctx: AssemblyContext, systemEntryIds?: (string | null)[]): PreCallInjectionInputs {
  return {
    agentId: AGENT, turnNumber: 1, modelId: 'test-model',
    messages: messages as unknown as PreCallInjectionInputs['messages'],
    systemPrompt: 'you are Helper',
    ctx: (systemEntryIds ? { systemEntryIds } : {}) as PreCallInjectionInputs['ctx'],
    mctx,
    volatileFrom: 1,
    counterparty: { kind: 'engine', name: 'engine' } as unknown as PreCallInjectionInputs['counterparty'],
    steerAwaitingConfirm: null,
    turnCtx: { agentId: AGENT, conversationId: null, root: null } as unknown as PreCallInjectionInputs['turnCtx'],
    db: mockDb.current as unknown as PreCallInjectionInputs['db'],
  };
}

describe('a technique counts once a turn when its steps reach the agent', () => {
  it('a weak "may be relevant" note counts nothing', async () => {
    const ask = 'Write me the weekly summary.';
    const messages: Array<{ role: string; content: unknown }> = [{ role: 'user', content: ask }];
    const state = advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 });
    await injectTechniqueAndGapHints(state, { agentId: AGENT, lastUserMessageContent: ask, mctx: {} as never, messages: messages as never });
    expect(messages.slice(1).map((m) => String(m.content)).join('\n')).toContain('"Weekly summary"');
    expect(usageRows()).toBe(0);
    expect(usageCount()).toBe(0);
  });

  it('use_technique and two section reads in one turn count once', async () => {
    openTurnContext(AGENT).turnNumber = 1;
    await useTechnique();
    await readSection('Summary');
    await readSection('Summary');
    expect(usageCount()).toBe(1);
    expect(usageRows()).toBe(1);
  });

  it('the same three calls in a second turn count again', async () => {
    openTurnContext(AGENT).turnNumber = 1;
    await useTechnique();
    await readSection('Summary');
    await readSection('Summary');
    openTurnContext(AGENT).turnNumber = 2;
    await useTechnique();
    await readSection('Summary');
    await readSection('Summary');
    expect(usageCount()).toBe(2);
    expect(usageRows()).toBe(2);
  });

  it('a read of a section that does not exist counts nothing', async () => {
    openTurnContext(AGENT).turnNumber = 1;
    const out = await readSection('No Such Section');
    expect(out.content).toContain('Error: section "No Such Section" not found');
    expect(usageRows()).toBe(0);
    expect(usageCount()).toBe(0);
  });

  it('a use does not touch techniques.updated_at', async () => {
    mockDb.current!.prepare("UPDATE techniques SET updated_at = '2020-01-01 00:00:00' WHERE id = 't-summary'").run();
    openTurnContext(AGENT).turnNumber = 1;
    await readSection('Summary');
    const updated = (mockDb.current!.prepare("SELECT updated_at AS u FROM techniques WHERE id = 't-summary'").get() as { u: string }).u;
    expect(updated).toBe('2020-01-01 00:00:00');
  });

  it('a strong match inlined in full counts one use', async () => {
    matchScore.value = 0.9;
    openTurnContext(AGENT).turnNumber = 1;
    const ask = 'Write me the weekly summary.';
    const messages: TestMessage[] = [{ role: 'user', content: ask }];
    const mctx = {} as AssemblyContext;
    const state = advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 });
    await injectTechniqueAndGapHints(state, { agentId: AGENT, lastUserMessageContent: ask, mctx, messages: messages as never });
    expect(mctx.techniqueStrong).toContain('--- TECHNIQUE: Weekly summary ---');
    await injectAndRecord(state, callInputs(messages, mctx));
    expect(usageCount()).toBe(1);
  });

  it('a strong match whose technique was deleted before the call counts nothing and does not throw', async () => {
    matchScore.value = 0.9;
    openTurnContext(AGENT).turnNumber = 1;
    const ask = 'Write me the weekly summary.';
    const messages: TestMessage[] = [{ role: 'user', content: ask }];
    const mctx = {} as AssemblyContext;
    const state = advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 });
    await injectTechniqueAndGapHints(state, { agentId: AGENT, lastUserMessageContent: ask, mctx, messages: messages as never });
    expect(mctx.techniqueStrong).toContain('--- TECHNIQUE: Weekly summary ---');
    mockDb.current!.prepare("DELETE FROM techniques WHERE id = 't-summary'").run();
    await expect(injectAndRecord(state, callInputs(messages, mctx))).resolves.toBeDefined();
    expect(usageRows()).toBe(0);
  });

  it('three model calls in that turn still count one use', async () => {
    matchScore.value = 0.9;
    openTurnContext(AGENT).turnNumber = 1;
    const ask = 'Write me the weekly summary.';
    const messages: TestMessage[] = [{ role: 'user', content: ask }];
    const mctx = {} as AssemblyContext;
    let state = advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 });
    await injectTechniqueAndGapHints(state, { agentId: AGENT, lastUserMessageContent: ask, mctx, messages: messages as never });
    for (let call = 1; call <= 3; call++) {
      state = (await injectAndRecord(advance(state, { loopCount: call }), callInputs(messages, mctx))).state;
    }
    expect(usageCount()).toBe(1);
  });

  it('a strong match too long to inline counts nothing', async () => {
    matchScore.value = 0.9;
    fs.writeFileSync(path.join(dir, 'TECHNIQUE.md'), `# Long\n${'x'.repeat(25_001)}\n`);
    openTurnContext(AGENT).turnNumber = 1;
    const ask = 'Write me the weekly summary.';
    const messages: TestMessage[] = [{ role: 'user', content: ask }];
    const mctx = {} as AssemblyContext;
    const state = advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 });
    await injectTechniqueAndGapHints(state, { agentId: AGENT, lastUserMessageContent: ask, mctx, messages: messages as never });
    expect(mctx.techniqueStrong).toContain('too long to show here');
    await injectAndRecord(state, callInputs(messages, mctx));
    expect(usageCount()).toBe(0);
  });

  // The agent stores no grants, so `mayUseTechnique` falls back to the derivation, which grants every
  // agent `'*'`; equipping `t-summary` is all the setup these cases need.
  it('equipped steps in the system prompt count one use', async () => {
    mockDb.current!.prepare("UPDATE agents SET equipped_techniques = '[\"t-summary\"]' WHERE id = ?").run(AGENT);
    openTurnContext(AGENT).turnNumber = 1;
    const messages: TestMessage[] = [{ role: 'user', content: 'Write me the weekly summary.' }];
    let state = advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 });
    for (let call = 1; call <= 3; call++) {
      state = (await injectAndRecord(advance(state, { loopCount: call }), callInputs(messages, {} as AssemblyContext, ['sys.techniques-equipped']))).state;
    }
    expect(usageCount()).toBe(1);
    expect(usageRows()).toBe(1);
  });

  it('the equipped steps in a second turn count again', async () => {
    mockDb.current!.prepare("UPDATE agents SET equipped_techniques = '[\"t-summary\"]' WHERE id = ?").run(AGENT);
    openTurnContext(AGENT).turnNumber = 1;
    const messages: TestMessage[] = [{ role: 'user', content: 'Write me the weekly summary.' }];
    const state = advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 });
    const first = await injectAndRecord(state, callInputs(messages, {} as AssemblyContext, ['sys.techniques-equipped']));
    expect(usageCount()).toBe(1);
    openTurnContext(AGENT).turnNumber = 2;
    await injectAndRecord(advance(first.state, { loopCount: 1 }), callInputs(messages, {} as AssemblyContext, ['sys.techniques-equipped']));
    expect(usageCount()).toBe(2);
  });

  it('a call whose system prompt lacks the equipped entry counts nothing', async () => {
    mockDb.current!.prepare("UPDATE agents SET equipped_techniques = '[\"t-summary\"]' WHERE id = ?").run(AGENT);
    openTurnContext(AGENT).turnNumber = 1;
    const messages: TestMessage[] = [{ role: 'user', content: 'Write me the weekly summary.' }];
    const state = advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 });
    await injectAndRecord(state, callInputs(messages, {} as AssemblyContext));
    expect(usageRows()).toBe(0);
    expect(usageCount()).toBe(0);
  });
});