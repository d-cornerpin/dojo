// A scripted picture provider for tests: real input files, a fetch that records every request and answers
// from a script, and the picture models a box would have. The test file mocks the fs facade with node:fs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import { readImageAsk } from '../image-inputs.js';
import type { ShapeCall } from '../image-generation.js';

export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
export const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>');
export const GOOGLE = 'https://generativelanguage.googleapis.com';

/** A real file in the test home, PNG bytes unless given. */
export function fixture(name: string, bytes: Buffer | string = PNG): string {
  const dir = path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-picture-inputs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), bytes);
  return path.join(dir, name);
}

export interface Sent { url: string; headers: Record<string, string>; body: unknown }

export function scriptFetch(answer: (url: string) => Response): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init: RequestInit = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) as unknown : init.body;
    sent.push({ url: String(input), headers: (init.headers ?? {}) as Record<string, string>, body });
    return answer(String(input));
  }));
  return sent;
}

export const json = (body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...headers } });

type Part = { mimeType: string; bytes: Buffer } | string;
/** A generateContent answer with these parts (a string is words) and these token counts. */
export const googleAnswer = (parts: Part[], usage = { promptTokenCount: 300, candidatesTokenCount: 1500 }, finishReason = 'STOP'): Response =>
  json({
    candidates: [{ finishReason, content: { parts: parts.map((p) => typeof p === 'string' ? { text: p } : { inlineData: { mimeType: p.mimeType, data: p.bytes.toString('base64') } }) } }],
    usageMetadata: usage,
  });

/** The Google call for these tool arguments, read the way the handler reads them. */
export function googleCall(args: Record<string, unknown>): ShapeCall {
  const read = readImageAsk(args);
  if (!read.ok) throw new Error(read.error);
  return { baseUrl: GOOGLE, apiModelId: 'gemini-nano-banana-3', key: 'test-key', prompt: String(args.description), ask: read.ask, signal: new AbortController().signal };
}

/** The generateContent body of the last request. */
export const lastBody = (sent: Sent[]) => sent[sent.length - 1].body as {
  contents: Array<{ parts: Array<Record<string, unknown>> }>; tools?: unknown; generationConfig: { imageConfig: Record<string, unknown> };
};

export const SEED_PICTURE_MODELS = `
  INSERT INTO agents (id, name, status, session_started_at) VALUES ('a1', 'Helper', 'idle', '1970-01-01');
  INSERT INTO providers (id, name, type, base_url, auth_type, behaves_like) VALUES
    ('g', 'Google (images)', 'openai-compatible', '${GOOGLE}', 'api_key', 'gemini-api'),
    ('or', 'OpenRouter', 'openai-compatible', 'https://openrouter.ai/api', 'api_key', NULL);
  INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled, input_cost_per_m, output_cost_per_m) VALUES
    ('m-g', 'g', 'Nano Banana 3', 'gemini-nano-banana-3', '["image_generation"]', 1, 1.5, 30),
    ('m-or', 'or', 'Nano Banana 3', 'google/gemini-nano-banana-3', '["image_generation"]', 1, 1.5, 30);`;
