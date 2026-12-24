// A picture that could not be described is tried again when a person sends it again: on the first model call of
// the turn that answers them, and on no later call and no turn of the engine's own.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
}));
const callModelSpy = vi.fn();
vi.mock('../../../../model.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../model.js')>()),
  callModel: (...a: unknown[]) => callModelSpy(...(a as [])),
}));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 0 }));
vi.mock('../../../../../services/vision-model.js', () => ({
  getEffectiveVisionModel: () => ({ modelId: 'describer', providerId: 'p', apiModelId: 'describer', source: 'fallback' }),
}));

import { runMigrations } from '../../../../../db/migrations.js';
import { imageFingerprint, lookupVisionCaption, recordVisionCaption } from '../../../../../services/vision-captions.js';
import { advance, initState } from '../../../state.js';
import { runCallLLM, CALL_LLM_PHASE, type CallLLMContext } from '../index.js';

const AGENT = 'courier';
const PICTURE = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'BIKE' } };
const shown = (words: string) => ({ role: 'user', content: [{ type: 'text', text: words }, PICTURE] });
const described = (): number => callModelSpy.mock.calls.filter((c) => (c[0] as { modelId: string }).modelId === 'describer').length;
const sentToTheAgent = (): string => JSON.stringify(callModelSpy.mock.calls.map((c) => c[0] as { modelId: string; messages: unknown }).find((c) => c.modelId === 'blind')!.messages);

async function call(messages: unknown[], opts: { loopCount?: number; root?: string } = {}): Promise<void> {
  await runCallLLM(advance(initState({ agentId: AGENT } as unknown as Parameters<typeof initState>[0]), { phase: CALL_LLM_PHASE, loopCount: opts.loopCount ?? 1 }), {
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

  it.each([
    ['an older picture', [shown('look'), { role: 'assistant', content: 'I could not see it' }, { role: 'user', content: 'what is 15% of 240?' }], {}],
    ['a later call of the turn', [shown('look')], { loopCount: 2 }],
    ['a turn no person asked for', [shown('look')], { root: 'engine' }],
  ])('%s is not tried again', async (_name, messages, opts) => {
    await call(messages, opts);
    expect(described()).toBe(0);
  });
});
