// A picture that could not be described is tried again when a person sends it again or the agent opens it again, and
// on no later call. One the agent opens is never announced as sent by the person.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
}));
const callModelSpy = vi.fn();
vi.mock('../../../../model.js', { spy: true });
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 0 }));
vi.mock('../../../../../services/vision-model.js', () => ({
  getFallbackVisionModel: () => ({ modelId: 'describer', providerId: 'p', apiModelId: 'describer', source: 'fallback' }),
}));

import { runMigrations } from '../../../../../db/migrations.js';
import { imageFingerprint, lookupVisionCaption, recordVisionCaption } from '../../../../../services/vision-captions.js';
import { advance, initState } from '../../../state.js';
import { runCallLLM, CALL_LLM_PHASE, type CallLLMContext } from '../index.js';
import { callModel } from '../../../../model.js';

const AGENT = 'courier';
const PICTURE = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'BIKE' } };
const shown = (words: string) => ({ role: 'user', content: [{ type: 'text', text: words }, PICTURE] });
const opened = [
  { role: 'user', content: 'sort my photos' },
  { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'file_read', input: { path: 'a.png' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [PICTURE] }] },
];
const described = (): number => callModelSpy.mock.calls.filter((c) => (c[0] as { modelId: string }).modelId === 'describer').length;
const sentToTheAgent = (): string => JSON.stringify(callModelSpy.mock.calls.map((c) => c[0] as { modelId: string; messages: unknown }).find((c) => c.modelId === 'blind')!.messages);

const notes = () => mockDb.current!.prepare("SELECT content FROM messages WHERE role = 'system'").all();

async function call(messages: unknown[], opts: { loopCount?: number; root?: string; retriedEmptyResponse?: boolean } = {}): Promise<void> {
  await runCallLLM(advance(initState({ agentId: AGENT } as unknown as Parameters<typeof initState>[0]), { phase: CALL_LLM_PHASE, loopCount: opts.loopCount ?? 1, retriedEmptyResponse: opts.retriedEmptyResponse ?? false }), {
    agentId: AGENT, turnCtx: { agentId: AGENT, conversationId: null, root: { kind: opts.root ?? 'ask', id: 'm1', conversationId: null } }, turnNumber: 2,
    counterparty: { kind: 'user', name: 'the owner', relation: 'owner', channel: 'dashboard', senderId: null, threadId: null },
    isA2ATurn: false, isAutoRouted: false, selection: { modelId: 'blind', routerTier: null, excludedModels: [] },
    messages, systemPrompt: 'you are courier', assembled: { systemEntryIds: [], messageEntryIds: [], reserveTokens: 0 },
    modelContext: {}, volatileFrom: messages.length, steerAwaitingConfirm: null,
    assemblyTurnContext: { latestUserSource: null }, revertTriggerStampOnAbort: () => undefined,
  } as unknown as CallLLMContext);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(callModel).mockImplementation((...a) => callModelSpy(...a));
  const db = mockDb.current = new Database(':memory:');
  runMigrations();
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, is_enabled, capabilities, context_window)
              VALUES ('blind', 'p', 'Blind', 'blind', 1, '["tools"]', 200000)`).run();
  db.prepare("INSERT INTO agents (id, name, model_id, status) VALUES (?, 'Courier', 'blind', 'idle')").run(AGENT);
  recordVisionCaption(imageFingerprint(PICTURE)!, 'failed', null, null);
  callModelSpy.mockResolvedValue({ content: 'a red bicycle', toolCalls: [], inputTokens: 1, outputTokens: 1, stopReason: 'end_turn' });
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a picture sent again is looked at again', () => {
  it('the person sends the picture again and it is described, and the description replaces the failure', async () => {
    await call([shown('look'), { role: 'assistant', content: 'I could not see it' }, shown('again')]);
    expect(described()).toBe(1);
    expect(sentToTheAgent()).toContain('a red bicycle');
    expect(lookupVisionCaption(imageFingerprint(PICTURE)!)).toMatchObject({ outcome: 'captioned', caption: 'a red bicycle' });
  });

  it('a picture the agent opens again is described, and nobody is said to have sent it', async () => {
    await call(opened, { loopCount: 2 });
    expect(described()).toBe(1);
    expect(sentToTheAgent()).toContain('a red bicycle');
    expect(notes()).toEqual([]);
  });

  it('an opened picture nobody could describe leaves the agent on its job', async () => {
    mockDb.current!.prepare('DELETE FROM vision_captions').run();
    callModelSpy.mockImplementation(async (p: { modelId: string }) => {
      if (p.modelId === 'describer') throw new Error('down');
      return { content: 'ok', toolCalls: [], inputTokens: 1, outputTokens: 1, stopReason: 'end_turn' };
    });
    await call(opened, { loopCount: 2 });
    expect(sentToTheAgent()).toContain('you have NOT seen it');
    expect(sentToTheAgent()).not.toContain('Do NOT continue any prior topic');
    expect(notes()).toEqual([]);
  });

  it.each([
    ['an older picture', [shown('look'), { role: 'assistant', content: 'I could not see it' }, { role: 'user', content: 'what is 15% of 240?' }], {}],
    ['a later call of the turn', [shown('look'), { role: 'assistant', content: 'one moment' }, { role: 'user', content: 'the tool result' }], { loopCount: 2 }],
    ['the same picture after an empty answer', [shown('look')], { loopCount: 2, retriedEmptyResponse: true }],
    ['a turn no person asked for', [shown('look')], { root: 'engine' }],
  ])('%s is not tried again', async (_name, messages, opts) => {
    await call(messages, opts);
    expect(described()).toBe(0);
  });
});
