// The picture check runs for the model that is dialled: a text-only model taken over after a failure, or by the
// budget redirect, gets the note in place of the raw picture, and the stable region still ends where it did.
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

import { callWithRetryAndFallback, type ModelCallInputs } from '../model-call.js';
import { runMigrations } from '../../../../../db/migrations.js';
import { UNCAPTIONED_IMAGE_STUB } from '../../../../../services/vision-captions.js';
import { initState } from '../../../state.js';

const AGENT = 'courier';
const OK = { content: 'here you go', toolCalls: [], inputTokens: 10, outputTokens: 3, stopReason: 'end_turn' };
interface Dial { modelId: string; messages: Array<{ content: unknown }>; stableUntil?: number; refitFor: (id: string) => Promise<Omit<Dial, 'modelId' | 'refitFor'> | null> }
const dials = (): Dial[] => callModelSpy.mock.calls.map((c) => c[0] as Dial);
const text = (d: Pick<Dial, 'messages'>): string => JSON.stringify(d.messages);

const inputs = (): ModelCallInputs => ({
  agentId: AGENT, turnCtx: {}, turnNumber: 1, messageId: 'msg-1', systemPrompt: 'you are courier',
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'RAWPICTURE' } }] },
    { role: 'user', content: 'and hurry' },
    { role: 'user', content: 'THE TAIL' },
  ],
  isAutoRouted: true, isA2ATurn: false, excludedModels: [], revertTriggerStampOnAbort: () => undefined,
  routerTier: 'standard', counterparty: { kind: 'user' }, volatileFrom: 2, assemblyTurnContext: { latestUserSource: null },
}) as unknown as ModelCallInputs;

beforeEach(() => {
  vi.clearAllMocks();
  const db = mockDb.current = new Database(':memory:');
  runMigrations();
  db.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Courier', 'idle')").run(AGENT);
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('cloud', 'Cloud', 'openai', 'api_key')").run();
  ['["tools","vision"]', '["tools"]', '["tools","vision"]'].forEach((caps, i) => {
    const id = ['seeing', 'text-only', 'seeing-too'][i];
    db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, is_enabled, capabilities, context_window, input_cost_per_m, output_cost_per_m)
                VALUES (?, 'cloud', ?, ?, 1, ?, 200000, 0, 0)`).run(id, id, id, caps);
    db.prepare("INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES ('standard', ?, ?)").run(id, i);
  });
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a model taken over is not sent a picture it cannot see', () => {
  it('the picture goes to the other seeing model first, and the text-only one after it gets the note', async () => {
    callModelSpy.mockRejectedValueOnce(new Error('first failed')).mockRejectedValueOnce(new Error('second failed')).mockResolvedValue(OK);
    await callWithRetryAndFallback(initState({ agentId: AGENT } as unknown as Parameters<typeof initState>[0]), 'seeing', inputs());

    const [first, second, third] = dials();
    expect([first.modelId, second.modelId, third.modelId]).toEqual(['seeing', 'seeing-too', 'text-only']);
    expect(text(first)).toContain('RAWPICTURE');
    expect(text(second)).toContain('RAWPICTURE');
    expect(text(third)).not.toContain('RAWPICTURE');
    expect(text(third)).toContain(UNCAPTIONED_IMAGE_STUB);
    expect(third.messages[third.stableUntil!].content, 'the tail still starts at the tail').toBe('THE TAIL');
  });

  it('the array handed to the budget redirect is checked for its model too', async () => {
    callModelSpy.mockResolvedValue(OK);
    await callWithRetryAndFallback(initState({ agentId: AGENT } as unknown as Parameters<typeof initState>[0]), 'seeing', inputs());

    const { refitFor } = dials()[0];
    expect(await refitFor('seeing-too'), 'nothing to change for a model that sees').toBeNull();
    const refit = await refitFor('text-only');
    expect(text(refit!)).not.toContain('RAWPICTURE');
    expect(refit!.messages[refit!.stableUntil!].content).toBe('THE TAIL');
  });
});
