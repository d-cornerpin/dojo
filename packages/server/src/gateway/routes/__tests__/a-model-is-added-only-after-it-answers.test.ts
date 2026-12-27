// A model added on a plain OpenAI-compatible server gets one short test call: a reply call shows it can use tools,
// words with the forced form accepted show it is text only (the one verdict that is stored), no answer refuses it. Other providers are never called.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import realOs from 'node:os';
import path from 'node:path';

vi.mock('../../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-model-answers');
  return { homeDir: (): string => dir, dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs) };
});
const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const { callModel, checkBudget } = vi.hoisted(() => ({ callModel: vi.fn(), checkBudget: vi.fn() }));
vi.mock('../../../agent/model.js', () => ({ callModel }));
vi.mock('../../../costs/budget.js', async (importOriginal) => ({ ...(await importOriginal<object>()), checkBudget }));

import { runMigrations } from '../../../db/migrations.js';
import { clearSecretsCache } from '../../../config/loader.js';
import { getPrimaryAgentId } from '../../../config/platform.js';
import { stoppedAgents } from '../../../agent/shared-state.js';
import { probeByCall, backfillEmptyCapabilities } from '../../../services/capabilities.js';
import { enforceModelCapabilities } from '../../../agent/v2/steps/call-llm/vision-gate.js';
import { configRouter } from '../config.js';

const db = (): Database.Database => mockDb.current!;
const post = (p: string, body: unknown): Promise<Response> => configRouter.request(p, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const capsOf = (apiModelId: string): unknown => {
  const row = db().prepare('SELECT capabilities FROM models WHERE api_model_id = ?').get(apiModelId) as { capabilities: string } | undefined;
  return row && JSON.parse(row.capabilities);
};
const add = (body: Record<string, unknown> = {}): Promise<Response> => post('/providers/plain/add-model', { apiModelId: 'new-model', ...body });

function seed(type = 'openai-compatible', baseUrl = 'http://127.0.0.1:1/v1', behavesLike: string | null = null): string {
  db().prepare("INSERT INTO providers (id, name, type, base_url, auth_type, behaves_like) VALUES ('plain', 'Plain', ?, ?, 'none', ?)")
    .run(type, baseUrl, behavesLike);
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled)
    VALUES ('m-plain', 'plain', 'Plain Model', 'plain-model', '[]', 0)`).run();
  return 'm-plain';
}

beforeEach(() => {
  fs.rmSync(path.join(process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir(), 'dojo-model-answers'), { recursive: true, force: true });
  clearSecretsCache();
  mockDb.current = new Database(':memory:');
  runMigrations();
  callModel.mockReset();
  checkBudget.mockReset().mockReturnValue({ allowed: true });
});
afterEach(() => { stoppedAgents.clear(); mockDb.current?.close(); mockDb.current = null; });

describe('the test call says whether a new model answers, and whether it can call a tool', () => {
  it('a reply call shows tools, from one plain call that outlives the turn', async () => {
    callModel.mockResolvedValue({ content: 'READY', toolCalls: [], replyCall: true });
    expect(await probeByCall(seed())).toBe('tools');
    expect(callModel).toHaveBeenCalledTimes(1);
    expect(callModel.mock.calls[0][0]).toMatchObject({ modelId: 'm-plain', tools: false, forceReply: true, abortScope: 'background', purpose: 'model_probe' });
  });

  it.each([
    [{ content: 'Ready.', replyCall: false }, 'text'],
    [{ content: 'READY' }, null],
    [{ content: 'I cannot help with that.', replyCall: false }, 'none'],
  ])('the answer %j gives %s', async (answer, verdict) => {
    callModel.mockResolvedValue({ toolCalls: [], ...answer });
    expect(await probeByCall(seed())).toBe(verdict);
  });

  it('a call that throws gives none, and null when the owner stopped the main agent', async () => {
    callModel.mockRejectedValue(new Error('connection refused'));
    expect(await probeByCall(seed())).toBe('none');
    stoppedAgents.add(getPrimaryAgentId());
    expect(await probeByCall('m-plain')).toBeNull();
  });

  it.each([
    ['ollama', 'http://127.0.0.1:11434', null],
    ['openai-compatible', 'https://openrouter.ai/api/v1', null],
    ['openai-compatible', 'https://generativelanguage.googleapis.com', 'gemini-api'],
  ])('a %s provider at %s is never called', async (type, baseUrl, behavesLike) => {
    expect(await probeByCall(seed(type, baseUrl, behavesLike))).toBeNull();
    expect(callModel).not.toHaveBeenCalled();
  });

  it('with the day\'s budget spent, no call is made', async () => {
    checkBudget.mockReturnValue({ allowed: false });
    expect(await probeByCall(seed())).toBeNull();
    expect(callModel).not.toHaveBeenCalled();
  });

  it('a first-run Dojo with no agent row still gets an answer', async () => {
    db().prepare('DELETE FROM agents').run();
    callModel.mockResolvedValue({ content: 'READY', toolCalls: [], replyCall: true });
    expect(await probeByCall(seed())).toBe('tools');
  });
});

describe('adding a model from a plain server stores what the test call showed, or refuses it', () => {
  beforeEach(() => { seed(); });

  it.each([
    [{ content: 'READY', replyCall: true }, []],
    [{ content: 'Ready.', replyCall: false }, ['text']],
    [{ content: 'READY' }, []],
  ])('the answer %j stores %j', async (answer, caps) => {
    callModel.mockResolvedValue({ toolCalls: [], ...answer });
    expect((await add()).status).toBe(201);
    expect(capsOf('new-model')).toEqual(caps);
  });

  it('a model that passed is sent its first picture as it is', async () => {
    callModel.mockResolvedValue({ content: 'READY', toolCalls: [], replyCall: true });
    await add();
    const { id } = db().prepare("SELECT id FROM models WHERE api_model_id = 'new-model'").get() as { id: string };
    const picture = { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'aGk=' } };
    const messages = [{ role: 'user' as const, content: [picture] }];
    await enforceModelCapabilities(getPrimaryAgentId(), id, messages);
    expect(messages[0].content).toEqual([picture]);
  });

  it('a model that did not answer is not added, and the owner is told why in plain words', async () => {
    callModel.mockRejectedValue(new Error('connection refused'));
    const res = await add({ name: 'New Model' });
    expect(res.status).toBe(422);
    expect((await res.json() as { error: string }).error).toBe(
      'New Model did not answer a test call. Check that the server is running and the model name is right, then add it again.');
    expect(capsOf('new-model')).toBeUndefined();
  });

  it('a manual add with the owner\'s own boxes is never called', async () => {
    expect((await add({ capabilities: ['tools'] })).status).toBe(201);
    expect(callModel).not.toHaveBeenCalled();
    expect(capsOf('new-model')).toEqual(['tools']);
  });

  it('with the main agent stopped by the owner, the model is added and its abilities stay unknown', async () => {
    stoppedAgents.add(getPrimaryAgentId());
    callModel.mockRejectedValue(new Error('stopped'));
    expect((await add()).status).toBe(201);
    expect(capsOf('new-model')).toEqual([]);
  });

  it('the start-up backfill never makes a test call', async () => {
    await backfillEmptyCapabilities();
    expect(callModel).not.toHaveBeenCalled();
  });
});
