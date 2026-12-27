// A server's "this model does not support tools" is its own refusal, with its own words for the agent; a refusal of
// the required reply's tool_choice is not, and a refused picture stays a picture refusal. A refused ability is taken
// off the model the failed call really dialled, also for a routed agent or a call moved to another model.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { assembleContext } from '../../../memory/assembler.js';
import { initState } from '../state.js';
import { recoverFromError } from '../recovery.js';
import { openTurnContext, endTurnContext } from '../../turn-context.js';
import { recoveryRunStreak } from '../../shared-state.js';
import { classifyRecoverableProviderError } from '../classifiers/provider.js';
import { formatTierBNoteForAgent } from '../error-format.js';

const NOTE = 'The model\'s server does not accept tool definitions; the Dojo has noted it. Try the same step again: your tools will reach you in a form this model takes, or another model will take the step.';
const AGENT = 'primary';
const MODELS = ['m', 'routed-1', 'paid-1', 'free-1'];
const TOOLS_REFUSED = new Error('Ollama call failed: HTTP 400 {"error":"small-model does not support tools"}');

describe('a refused ability is its own kind of refusal', () => {
  it('a server that does not support tools is a tools refusal, with its own words', () => {
    const r = classifyRecoverableProviderError('Ollama call failed: HTTP 400 {"error":"registry.example.com/library/small-model does not support tools"}');
    expect(r?.kind).toBe('tools_unsupported');
    expect(formatTierBNoteForAgent('tools_unsupported')).toBe(NOTE);
  });

  it('a refused tool_choice is not a tools refusal', () => {
    expect(classifyRecoverableProviderError('400 tool_choice is not supported by this model')?.kind).not.toBe('tools_unsupported');
  });

  it('a refused picture is still a picture refusal', () => {
    expect(classifyRecoverableProviderError('400 this model does not support image input')?.kind).toBe('vision_mismatch');
  });
});

describe('a refused ability is learned on the model that refused', () => {
  const db = (): Database.Database => mockDb.current!;
  const capsOf = (id: string): string[] =>
    JSON.parse((db().prepare('SELECT capabilities FROM models WHERE id = ?').get(id) as { capabilities: string }).capabilities) as string[];
  const allCaps = (): string[][] => MODELS.map(capsOf);
  const turn = () => initState({ agentId: AGENT, turnNumber: 1, lastUserMessageContent: 'Read the build log' } as unknown as Parameters<typeof initState>[0]);
  async function refuse(err: Error, agentModel: string, dialled: string | null): Promise<void> {
    db().prepare('UPDATE agents SET model_id = ? WHERE id = ?').run(agentModel, AGENT);
    if (dialled) openTurnContext(AGENT).dialledModelId = dialled;
    await recoverFromError(turn(), err, { isUserFacingTurn: true });
  }

  beforeEach(() => {
    mockDb.current = new Database(':memory:');
    mockDb.current.pragma('foreign_keys = ON');
    runMigrations();
    recoveryRunStreak.clear();
    db().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'ollama', 'none')").run();
    for (const id of MODELS) {
      db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
                    VALUES (?, 'p', ?, ?, '["text","tools","vision"]', 64000, 1)`).run(id, id, id);
    }
    db().prepare("INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')").run();
    insertMessage({ id: 'ask-1', agentId: AGENT, role: 'user', content: 'Read the build log', turnNumber: 1, channel: 'dashboard', senderId: 'owner',
      inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }) });
  });
  afterEach(() => { endTurnContext(AGENT); mockDb.current?.close(); mockDb.current = null; });

  it('a fixed agent: its model loses tools, the agent is not in error, and its next view carries the words', async () => {
    await refuse(TOOLS_REFUSED, 'm', 'm');
    expect(capsOf('m')).not.toContain('tools');
    expect((db().prepare('SELECT status FROM agents WHERE id = ?').get(AGENT) as { status: string }).status).not.toBe('error');
    endTurnContext(AGENT);
    expect((await assembleContext(AGENT, 'm')).eventsLane).toContain(NOTE);
  });

  it('a routed agent: the model the router dialled loses tools', async () => {
    await refuse(TOOLS_REFUSED, 'auto', 'routed-1');
    expect(capsOf('routed-1')).not.toContain('tools');
  });

  it('a call moved to another model: the model that refused loses tools, the agent\'s own keeps them', async () => {
    await refuse(TOOLS_REFUSED, 'paid-1', 'free-1');
    expect(capsOf('free-1')).not.toContain('tools');
    expect(capsOf('paid-1')).toContain('tools');
  });

  it('a refused picture on a routed agent: the dialled model loses vision', async () => {
    await refuse(new Error('400 this model does not support image input'), 'auto', 'routed-1');
    expect(capsOf('routed-1')).not.toContain('vision');
  });

  it.each([400, 500].flatMap((status) => [
    [status, 'image input is not supported - hint: if this is unexpected, you may need to provide the mmproj'],
    [status, 'messages[1]: unknown variant `image_url`, expected `text`'],
  ] as const))('a refused picture told as HTTP %i "%s" is learned, and the agent is not in error', async (status, words) => {
    await refuse(Object.assign(new Error(`${status} ${words}`), { status }), 'm', 'm');
    expect(capsOf('m')).toEqual(['text', 'tools']);
    expect((db().prepare('SELECT status FROM agents WHERE id = ?').get(AGENT) as { status: string }).status).not.toBe('error');
  });

  it.each([
    ['a plain server fault', Object.assign(new Error('500 Internal Server Error'), { status: 500 }), 'm'],
    ['a refused sound part', new Error('400 unknown variant `input_audio`, expected one of `text`, `image_url`'), 'm'],
    ['a refusal that names neither ability', new Error('400 unrecognized request argument: foo'), 'm'],
    ['a refused picture format', new Error('400 You uploaded an unsupported image. Please make sure your image has of one the following formats: png, jpeg, gif, webp'), 'm'],
    ['a refused picture format told as a server fault', Object.assign(new Error('500 unsupported image format'), { status: 500 }), 'm'],
    ['a refused tool_choice', new Error('400 tool_choice is not supported by this model'), 'm'],
    ['no open bag', TOOLS_REFUSED, null],
  ])('%s changes no model', async (_name, err, dialled) => {
    const before = allCaps();
    await refuse(err, 'm', dialled);
    expect(allCaps()).toEqual(before);
  });
});
