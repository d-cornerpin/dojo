// A damaged conversation must still leave every provider door as a valid request: every tool result names
// a call above it, nothing in the request is empty, and no image placeholder travels without its image.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, sentBodies, DAMAGED, type ProviderForm } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

type SentMessage = Record<string, unknown>;
type CaseKey = 'a' | 'b' | 'c' | 'd';

const str = (x: unknown): string => (typeof x === 'string' ? x : '');
const blank = (s: string): boolean => s.trim() === '';
const partsOf = (m: SentMessage): SentMessage[] | null =>
  (Array.isArray(m.content) ? m.content as SentMessage[] : null);

/** Every text of a sent message, a tool result's own content included. */
const textsOf = (m: SentMessage): string[] => {
  if (typeof m.content === 'string') return [m.content];
  const out: string[] = [];
  const walk = (blocks: SentMessage[]): void => {
    for (const b of blocks) {
      if (b.type === 'text') out.push(str(b.text));
      else if (b.type === 'tool_result') {
        if (typeof b.content === 'string') out.push(b.content);
        else if (Array.isArray(b.content)) walk(b.content as SentMessage[]);
      }
    }
  };
  walk(partsOf(m) ?? []);
  return out;
};

/** Rule 1, per door: an OpenAI-family result names an earlier assistant `tool_calls` id; an Ollama tool
 *  message follows an assistant with `tool_calls` with only tool messages between; an Anthropic result names an earlier `tool_use`. */
const orphanResults = (form: ProviderForm, messages: SentMessage[]): string[] => {
  const bad: string[] = [];
  const offered = new Set<string>();
  messages.forEach((m, i) => {
    if (form === 'anthropic') {
      for (const b of partsOf(m) ?? []) {
        if (b.type === 'tool_use' && m.role === 'assistant') offered.add(str(b.id));
        if (b.type === 'tool_result' && !offered.has(str(b.tool_use_id))) bad.push(`${str(b.tool_use_id)} at ${i}`);
      }
    } else if (form === 'ollama') {
      if (m.role !== 'tool') return;
      let j = i - 1;
      while (j >= 0 && messages[j].role === 'tool') j -= 1;
      const prev = j >= 0 ? messages[j] : undefined;
      if (prev?.role !== 'assistant' || !Array.isArray(prev.tool_calls) || prev.tool_calls.length === 0) bad.push(`${str(m.tool_name)} at ${i}`);
    } else {
      if (m.role === 'assistant') for (const c of (m.tool_calls as SentMessage[] | undefined) ?? []) offered.add(str(c.id));
      if (m.role === 'tool' && !offered.has(str(m.tool_call_id))) bad.push(`${str(m.tool_call_id)} at ${i}`);
    }
  });
  return bad;
};

/** Rule 2: a string content is not blank; an array content is not empty and holds no blank text. The exceptions
 *  are an assistant carrying calls with `null`/`''` content (the wire form) and an Ollama message whose payload rides `images`. */
const emptyParts = (form: ProviderForm, messages: SentMessage[]): string[] => {
  const bad: string[] = [];
  messages.forEach((m, i) => {
    const where = `${m.role} at ${i}`;
    if (form === 'ollama' && Array.isArray(m.images) && (m.images as unknown[]).length > 0) return;
    const calls = m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0;
    if (m.content === null || typeof m.content === 'string') {
      if ((m.content === null || blank(m.content)) && !calls) bad.push(where);
    } else {
      const parts = partsOf(m) ?? [];
      if (parts.length === 0) bad.push(where);
      bad.push(...textsOf(m).filter(blank).map(() => where));
    }
  });
  return bad;
};

/** Rule 3: no text starting with the placeholder marker travels unless a later message of the same
 *  request carries an image (OpenAI-family `image_url`, Ollama `images`, Anthropic `image`). */
const strandedPlaceholders = (form: ProviderForm, messages: SentMessage[]): string[] => {
  const hasImage = (m: SentMessage): boolean => {
    if (form === 'ollama') return Array.isArray(m.images) && (m.images as unknown[]).length > 0;
    const wanted = form === 'anthropic' ? 'image' : 'image_url';
    const walk = (blocks: SentMessage[]): boolean => blocks.some((b) =>
      b.type === wanted || (b.type === 'tool_result' && Array.isArray(b.content) && walk(b.content as SentMessage[])));
    return walk(partsOf(m) ?? []);
  };
  return messages.flatMap((m, i) => textsOf(m)
    .filter((t) => t.startsWith('[Image loaded') && !messages.slice(i + 1).some(hasImage))
    .map((t) => `${t} at ${i}`));
};

const PAIRS: Array<[ProviderForm, CaseKey]> = [
  ['openai', 'a'], ['openai', 'b'], ['openai', 'c'], ['openai', 'd'],
  ['compatible', 'a'], ['compatible', 'b'], ['compatible', 'c'], ['compatible', 'd'],
  ['deepseek', 'a'], ['deepseek', 'b'], ['deepseek', 'c'], ['deepseek', 'd'],
  ['openrouter', 'a'], ['openrouter', 'b'], ['openrouter', 'c'], ['openrouter', 'd'],
  ['ollama', 'a'], ['ollama', 'b'], ['ollama', 'c'], ['ollama', 'd'],
  ['anthropic', 'a'], ['anthropic', 'b'], ['anthropic', 'c'],
];

describe('a damaged history leaves every provider door as a valid request', () => {
  it.each(PAIRS)('%s damaged case %s: every result names a call above it, nothing is empty, no image placeholder without its image', async (form, key) => {
    await callOn(form, false, DAMAGED[key]);
    const messages = (JSON.parse(sentBodies(form)[0]) as { messages: SentMessage[] }).messages;
    expect(orphanResults(form, messages), 'every tool result names a call above it').toEqual([]);
    expect(emptyParts(form, messages), 'nothing is empty').toEqual([]);
    expect(strandedPlaceholders(form, messages), 'no image placeholder without an image').toEqual([]);
  });
});
