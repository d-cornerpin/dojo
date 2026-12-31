// mac_control display over the real model call: an invented picture, and a picture model that answers at the network's edge.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const seen = vi.hoisted(() => ({ capture: vi.fn(), model: { modelId: '', providerId: '', apiModelId: 'x', source: 'fallback' } }));
vi.mock('../../../db/connection.js', async () => (await import('../../__tests__/fixtures/provider-wire.js')).connectionModule());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../screen-picture.js', () => ({ takeScreenPicture: seen.capture, SCREEN_PERMISSION_WORDS: 'no permission' }));
vi.mock('../../../services/vision-model.js', () => ({ getEffectiveVisionModel: () => seen.model }));

import { db, useProviderWire } from '../../__tests__/fixtures/provider-wire.js';
import { hidHandlers } from '../../tools/cat/hid.js';
import { abortInFlight, countAbortable } from '../../shared-state.js';
import { endTurnContext, openTurnContext } from '../../turn-context.js';
import { getOllamaLock } from '../../../services/ollama-lock.js';
import { dotPicture } from '../picture.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });
const dir = mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || tmpdir(), 'dot-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Dot = 'hangs' | 'fails' | 'right';
let dot: Dot;
let calls: string[];
/** The picture model's server: the picture is answered at once, the dot as `dot` says. */
const server = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const local = String(input instanceof Request ? input.url : input).endsWith('/api/chat');
  const isDot = String(init?.body).includes('white dot');
  calls.push(isDot ? 'dot' : 'picture');
  if (isDot && dot === 'hangs') await new Promise((_, no) => init?.signal?.addEventListener('abort', () => no(new DOMException('Aborted', 'AbortError')), { once: true }));
  if (isDot && dot === 'fails') return new Response('{"error":{"message":"offline"}}', { status: 503 });
  const text = JSON.stringify({ description: 'A form with Save', points: [isDot ? ['dot', 1048, 514] : ['Save', 400, 200]] });
  return local
    ? new Response(`${JSON.stringify({ message: { role: 'assistant', content: text } })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 })}\n`)
    : new Response(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'x', choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
};

const look = async (agent: string): Promise<string> => String((await hidHandlers.mac_control!({ agentId: agent, args: { action: 'display' } } as never) as { content: string }).content);
const settled = (agent: string) => vi.waitFor(() => { expect(calls).toContain('dot'); expect(countAbortable(agent)).toBe(0); });
const dots = (): number => calls.filter((c) => c === 'dot').length;

let n = 0;
beforeEach(() => {
  dot = 'right';
  calls = [];
  vi.stubGlobal('fetch', server);
  seen.capture.mockImplementation(async () => { const f = path.join(dir, 'screen.png'); writeFileSync(f, dotPicture([800, 400])); return f; });
  db.current!.prepare("UPDATE providers SET base_url = 'https://models.example.com/v1' WHERE id = 'p-compatible'").run();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); endTurnContext('a-compatible'); endTurnContext('a-ollama'); });
const seeWith = (form: 'compatible' | 'ollama'): string => {
  seen.model = { ...seen.model, modelId: `m-${form}`, providerId: `p-${form}`, apiModelId: `x${++n}` };
  openTurnContext(`a-${form}`).convKey = 'dashboard';
  return `a-${form}`;
};

describe('the calibration dot', () => {
  it('hangs beside the picture: the answer comes at once and names no place', async () => {
    dot = 'hangs';
    const agent = seeWith('compatible');
    const said = await look(agent);
    expect(said).toContain('A form with Save');
    expect(said).not.toContain('Screen points:');
    expect(said).toContain('take the picture again in a moment');
    await vi.waitFor(() => expect(dots()).toBe(1));
    expect(await look(agent)).toContain('take the picture again later');
    abortInFlight(agent, 'user-stop', { scope: 'all' });
    await settled(agent);
    expect(dots()).toBe(1);
  });

  it('is learned beside the work, and the next picture gives the right place', async () => {
    const agent = seeWith('compatible');
    await look(agent);
    await settled(agent);
    expect(await look(agent)).toContain('Save [400,200]');
    expect(calls).toEqual(['picture', 'dot', 'picture']);
  });

  it('that fails is asked about once in ten minutes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    dot = 'fails';
    const agent = seeWith('compatible');
    for (let i = 0; i < 3; i++) {
      expect(await look(agent)).toContain('A form with Save');
      await settled(agent);
      await vi.advanceTimersByTimeAsync(180_000);
    }
    expect(dots()).toBe(1);
    dot = 'right';
    await vi.advanceTimersByTimeAsync(120_000);
    await look(agent);
    await vi.waitFor(() => expect(dots()).toBe(2));
    await settled(agent);
    expect(await look(agent)).toContain('Save [400,200]');
  });

  it('cut by the owner\'s Stop leaves nothing held', async () => {
    dot = 'hangs';
    const agent = seeWith('compatible');
    await look(agent);
    await vi.waitFor(() => expect(dots()).toBe(1));
    expect(abortInFlight(agent, 'preempt')).toBe(0);   // what ends the turn alone leaves the dot
    expect(abortInFlight(agent, 'user-stop', { scope: 'all' })).toBe(1);
    await settled(agent);
    expect(await look(agent)).toContain('A form with Save');
  });

  it('waits for the end of a person\'s turn on a local model, which answers one call at a time', async () => {
    dot = 'hangs';
    const agent = seeWith('ollama');
    expect(await look(agent)).toContain('take the picture again in your next turn');
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual(['picture']);
    expect(getOllamaLock().localBusy('p-ollama')).toBe(0);
    dot = 'right';
    endTurnContext(agent);
    await settled(agent);
    expect(await look(agent)).toContain('Save [400,200]');
  });

  it.each(['the same agent', 'another agent'])('that runs on a local model gives way when a person writes to %s', async (who) => {
    dot = 'hangs';
    const agent = seeWith('ollama');
    await look(agent);
    endTurnContext(agent);
    await vi.waitFor(() => expect(dots()).toBe(1));
    const answers = who === 'the same agent' ? agent : 'a-compatible';
    openTurnContext(answers).convKey = 'dashboard';
    const { callModel } = await import('../../model.js');
    await callModel({ agentId: answers, modelId: 'm-ollama', messages: [{ role: 'user', content: 'hello' }], systemPrompt: 'x', tools: false });
    expect(countAbortable(agent)).toBe(0);
    expect(await look(agent)).toContain('take the picture again later');
    expect(dots()).toBe(1);
  });

  it('on a local model is left alone by a person whose agent uses a hosted one', async () => {
    dot = 'hangs';
    const agent = seeWith('ollama');
    await look(agent);
    endTurnContext(agent);
    await vi.waitFor(() => expect(dots()).toBe(1));
    openTurnContext('a-compatible').convKey = 'dashboard';
    const { callModel } = await import('../../model.js');
    await callModel({ agentId: 'a-compatible', modelId: 'm-compatible', messages: [{ role: 'user', content: 'hello' }], systemPrompt: 'x', tools: false });
    expect(countAbortable(agent)).toBe(1);
    abortInFlight(agent, 'user-stop', { scope: 'all' });
    await settled(agent);
  });
});
