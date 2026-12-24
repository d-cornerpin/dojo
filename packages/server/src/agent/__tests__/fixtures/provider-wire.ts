// One provider of each form in `model.ts`, seeded into a test DB, with every request the real
// builders send captured as it leaves: an HTTP stub for OpenAI, OpenAI-compatible and Ollama,
// a fake Anthropic SDK client, and a fake subscription (Agent SDK) call.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type Database from 'better-sqlite3';
import type Anthropic from '@anthropic-ai/sdk';

export const db: { current: Database.Database | null } = { current: null };

export const FIXED_TOOLS = ['file_read', 'load_tool_docs', 'web_fetch'].map((name) => ({
  name,
  description: `The ${name} tool.`,
  input_schema: { type: 'object', properties: { arg: { type: 'string' } }, required: ['arg'] },
}));

/** What the next HTTP request is answered with. A text reply may carry its own `usage`, which the stub sends in place of the fixed one (`null`: the server counted nothing), and `pieces`, the text cut into the stream pieces it is sent as. */
export type StubReply = { text: string; pieces?: string[]; headers?: Record<string, string>; usage?: Record<string, unknown> | null } | { toolCall: { name: string; args: string } } | { toolCalls: Array<{ name: string; args: string; id?: string }> }
  | { status: number; message?: string; headers?: Record<string, string> } | { cut: string } | { refused: true }
  | { unfinished: string } | { errorLine: string };

export const wire = {
  http: [] as Array<{ url: string; body: string }>,
  replies: [] as StubReply[],
  anthropic: [] as unknown[],
  anthropicReplies: [] as StubReply[],
  // The options each fake Anthropic client was built with, so a test can see what it asked for.
  anthropicClients: [] as Array<Record<string, unknown>>,
  sdk: [] as Array<Record<string, unknown>>,
  sdkReplies: [] as StubReply[],
  url: '',
};

const sse = (o: unknown): string => `data: ${JSON.stringify(o)}\n\n`;
const chunk = (delta: Record<string, unknown>, finish: string | null = null): string =>
  sse({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] });

/** The shape the SDKs throw when the connection dies before any answer: fetch's error, with the socket error beneath it. */
const refusedError = (): Error => new Error('Connection error.', {
  cause: new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' }) }),
});

function answer(res: http.ServerResponse, url: string, reply: StubReply): void {
  if ('refused' in reply) {   // the connection dies before any answer: the socket goes, nothing was written
    res.socket?.destroy();
    return;
  }
  if ('status' in reply) {
    res.writeHead(reply.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: reply.message ?? 'tool_choice is not supported', type: 'invalid_request_error' } }));
    return;
  }
  if ('cut' in reply) {   // one piece of the answer, then the connection drops: no finish, no [DONE], no `done: true`
    const ndjson = url.startsWith('/api/chat');
    res.writeHead(200, { 'content-type': ndjson ? 'application/x-ndjson' : 'text/event-stream' });
    res.write(ndjson ? `${JSON.stringify({ message: { role: 'assistant', content: reply.cut } })}\n` : chunk({ content: reply.cut }), () => res.destroy());
    return;
  }
  if ('unfinished' in reply) {   // the whole body arrives and the connection closes politely; Ollama never said it was done
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message: { role: 'assistant', content: reply.unfinished } })}\n`);
    return;
  }
  if ('errorLine' in reply) {   // an answer, then Ollama's own error line: the server said what went wrong
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.write(`${JSON.stringify({ message: { role: 'assistant', content: 'Half an answer' } })}\n`);
    res.end(`${JSON.stringify({ error: reply.errorLine })}\n`);
    return;
  }
  if (url.startsWith('/api/chat')) {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    for (const piece of 'pieces' in reply && reply.pieces ? reply.pieces : ['text' in reply ? reply.text : '']) res.write(`${JSON.stringify({ message: { role: 'assistant', content: piece } })}\n`);
    res.end(`${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 3, eval_count: 4 })}\n`);
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  if ('text' in reply) for (const piece of reply.pieces ?? [reply.text]) res.write(chunk({ content: piece }));
  else {
    const calls = 'toolCalls' in reply ? reply.toolCalls : [reply.toolCall];
    res.write(chunk({ tool_calls: calls.map((c, index) => ({ index, id: c.id ?? `call_${index}`, type: 'function', function: { name: c.name, arguments: c.args } })) }));
  }
  res.write(chunk({}, 'text' in reply ? 'stop' : 'tool_calls'));
  // A text reply may bring its own usage; a tool reply keeps the fixed one.
  res.write(sse({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [], usage: 'usage' in reply && reply.usage !== undefined ? reply.usage : { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } }));
  res.end('data: [DONE]\n\n');
}

export async function startStub(): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += String(c); });
    req.on('end', () => {
      const url = req.url ?? '';
      if (!url.includes('/chat/completions') && !url.startsWith('/api/chat')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      wire.http.push({ url, body: raw });
      answer(res, url, wire.replies.shift() ?? { text: 'Plain answer.' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  wire.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return server;
}

/** The `@anthropic-ai/sdk` module, faked: `messages.stream` records its request and plays a reply. */
export function fakeAnthropicModule(): Record<string, unknown> {
  class APIError extends Error {
    readonly headers: Headers | undefined;
    constructor(readonly status: number, message?: string, headers?: Record<string, string>) {
      super(message ?? `${status} tool_choice is not supported`);
      if (headers) this.headers = new Headers(headers);   // the SDK holds a fetch `Headers`, readable only through `.get`
    }
  }
  class FakeStream {
    private handlers: Record<string, Array<(x: unknown) => void>> = {};
    constructor(private reply: StubReply) {}
    on(ev: string, fn: (x: unknown) => void): FakeStream { (this.handlers[ev] ??= []).push(fn); return this; }
    /** The fetch Response the real SDK stream carries; only a reply with headers has one. */
    get response(): Response | undefined {
      return 'headers' in this.reply ? new Response(null, { headers: this.reply.headers }) : undefined;
    }
    async finalMessage(): Promise<unknown> {
      if ('refused' in this.reply) throw refusedError();
      if ('status' in this.reply) throw new APIError(this.reply.status, this.reply.message, this.reply.headers);
      if ('cut' in this.reply) {
        for (const fn of this.handlers.streamEvent ?? []) fn({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } });
        for (const fn of this.handlers.text ?? []) fn(this.reply.cut);
        throw Object.assign(new TypeError('terminated'), { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) });
      }
      if ('text' in this.reply) for (const fn of this.handlers.text ?? []) fn(this.reply.text);
      else if ('toolCall' in this.reply) {
        const block = { type: 'tool_use', id: 'toolu_r', name: this.reply.toolCall.name, input: JSON.parse(this.reply.toolCall.args) };
        for (const fn of this.handlers.contentBlock ?? []) fn(block);
      }
      return { content: [], stop_reason: 'text' in this.reply ? 'end_turn' : 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } };
    }
  }
  class FakeAnthropic {
    static APIError = APIError;
    constructor(opts: Record<string, unknown>) { wire.anthropicClients.push(opts); }
    messages = {
      stream: (params: unknown): FakeStream => {
        wire.anthropic.push(JSON.parse(JSON.stringify(params)));
        return new FakeStream(wire.anthropicReplies.shift() ?? { text: 'Plain answer.' });
      },
    };
  }
  return { default: FakeAnthropic, APIError };
}

/** `providers/anthropic-sdk.js`, faked: the subscription call records what it was given. */
export function fakeSdkModule(): Record<string, unknown> {
  return {
    AgentSdkVisionUnsupportedError: class extends Error {},
    AgentSdkPatienceExceededError: class extends Error {},
    callAnthropicViaSdk: async (p: Record<string, unknown>) => {
      wire.sdk.push({ apiModelId: p.apiModelId, systemPrompt: p.systemPrompt, messages: p.messages, tools: p.tools, timeoutMs: p.timeoutMs, idleTimeoutMs: p.idleTimeoutMs });
      const reply = wire.sdkReplies.shift();
      if (reply && 'status' in reply) throw Object.assign(new Error(reply.message ?? `${reply.status} error`), { status: reply.status });
      if (reply && 'refused' in reply) throw refusedError();
      return { content: 'Plain answer.', toolCalls: [], inputTokens: 1, outputTokens: 1, stopReason: 'end_turn' };
    },
  };
}

export const PROVIDER_FORMS = ['anthropic', 'openai', 'compatible', 'deepseek', 'openrouter', 'ollama', 'sdk'] as const;
export type ProviderForm = typeof PROVIDER_FORMS[number];

/** One provider, one thinking model and one agent per form; agent id = `a-<form>`, model id = `m-<form>`. */
export function seedProviders(setCredential: (id: string, key: string, kind: 'api_key') => void): void {
  const d = db.current!;
  const rows: Array<[ProviderForm, string, string | null, string, string | null, string]> = [
    ['anthropic', 'anthropic', null, 'api_key', null, 'claude-x'],
    ['openai', 'openai', `${wire.url}/v1`, 'api_key', null, 'gpt-x'],
    ['compatible', 'openai-compatible', `${wire.url}/v1`, 'none', null, 'local-x'],
    ['deepseek', 'openai-compatible', `${wire.url}/v1`, 'none', 'deepseek-native', 'deepseek-v4-flash'],
    ['openrouter', 'openai-compatible', `${wire.url}/v1`, 'none', 'openrouter-proxy', 'vendor/model-x'],
    ['ollama', 'ollama', wire.url, 'none', null, 'local-ollama'],
    ['sdk', 'anthropic', null, 'agent-sdk', null, 'claude-sub'],
  ];
  for (const [form, type, base, auth, behaves, api] of rows) {
    d.prepare(`INSERT INTO providers (id, name, type, base_url, auth_type, behaves_like, is_validated, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, datetime('now'), datetime('now'))`).run(`p-${form}`, form, type, base, auth, behaves);
    d.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, thinking_enabled, is_enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, '["text","tools","thinking"]', 65536, 4096, 1, 1, datetime('now'), datetime('now'))`).run(`m-${form}`, `p-${form}`, form, api);
    d.prepare(`INSERT INTO agents (id, name, model_id, status, config, always_loaded_tools, created_at, updated_at)
      VALUES (?, ?, ?, 'idle', '{}', '["file_read"]', datetime('now'), datetime('now'))`).run(`a-${form}`, `Agent ${form}`, `m-${form}`);
    if (auth === 'api_key') setCredential(`p-${form}`, 'sk-fake-test-key', 'api_key');
  }
}

/** A history with a finished tool round (and its reasoning) before the new message. */
export const HISTORY: Array<{ role: 'user' | 'assistant'; content: string | Anthropic.ContentBlockParam[]; reasoningContent?: string }> = [
  { role: 'user', content: 'Read the file please.' },
  { role: 'assistant', reasoningContent: 'I should read it.', content: [{ type: 'tool_use', id: 'call_1', name: 'file_read', input: { arg: '/x' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'The file says hello.' }] },
  { role: 'assistant', content: 'It says hello.' },
  { role: 'user', content: 'Thanks, and what does that mean?' },
];

/** Four damaged histories, each ending on a user message: a result with no call, a call with no
 * result, blank texts, and a result whose only text is empty. */
export const DAMAGED: Record<'a' | 'b' | 'c' | 'd', typeof HISTORY> = {
  a: [
    { role: 'user', content: 'Hi.' },
    { role: 'assistant', content: 'Hello.' },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_gone', content: 'Stray result.' }] },
    { role: 'user', content: 'Go on.' },
  ],
  b: [
    { role: 'user', content: 'Read it.' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'file_read', input: { arg: '/x' } }] },
    { role: 'user', content: 'Never mind, what time is it?' },
  ],
  c: [
    { role: 'user', content: 'Hi.' },
    { role: 'assistant', content: [{ type: 'text', text: ' ' }] },
    { role: 'user', content: '' },
    { role: 'assistant', content: 'Hello.' },
    { role: 'user', content: 'Go on.' },
  ],
  d: [
    { role: 'user', content: 'Read it.' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'file_read', input: { arg: '/x' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: [{ type: 'text', text: '' }] }] },
    { role: 'assistant', content: 'It was empty.' },
    { role: 'user', content: 'Thanks.' },
  ],
};

/** Every request captured for the last call on this form, as the exact text that left. */
export function sentBodies(form: ProviderForm): string[] {
  if (form === 'anthropic') return wire.anthropic.map((p) => JSON.stringify(p, null, 1));
  if (form === 'sdk') return wire.sdk.map((p) => JSON.stringify(p, null, 1));
  return wire.http.map((r) => r.body);
}

export function resetWire(): void {
  wire.http = []; wire.replies = []; wire.anthropic = []; wire.anthropicReplies = []; wire.anthropicClients = []; wire.sdk = []; wire.sdkReplies = [];
}

/** The stub server for the file, and a fresh seeded database and wire for each test. */
export function useProviderWire(hooks: Pick<typeof import('vitest'), 'beforeAll' | 'afterAll' | 'beforeEach' | 'afterEach'>): void {
  let server: http.Server;
  hooks.beforeAll(async () => { server = await startStub(); });
  hooks.afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });
  hooks.beforeEach(async () => {
    const [{ default: Database }, { runMigrations }, loader, model] = await Promise.all([
      import('better-sqlite3'), import('../../../db/migrations.js'), import('../../../config/loader.js'), import('../../model.js')]);
    loader.clearSecretsCache();
    model.clearClientCache();
    db.current = new Database(':memory:');
    runMigrations();
    seedProviders(loader.setProviderCredential);
    resetWire();
  }, 300_000);   // the first test pays the cold import of the whole model graph, which a loaded machine makes slow
  hooks.afterEach(() => { db.current?.close(); db.current = null; });
}

/** One call on a form's agent and model, over the shared history or the one given. */
export const callOn = async (form: ProviderForm, forceReply: boolean, messages: typeof HISTORY = HISTORY, systemPrompt = 'You are a helpful agent.') => (await import('../../model.js')).callModel({
  agentId: `a-${form}`, modelId: `m-${form}`, messages: structuredClone(messages), systemPrompt, forceReply,
});

/** The JSON body of the i-th HTTP request. */
export const bodyOf = (i: number): Record<string, unknown> => JSON.parse(wire.http[i].body) as Record<string, unknown>;

/** The tool surface and the database connection, faked for `vi.mock`. */
export const surfaceModule = (): Record<string, unknown> => ({ getFilteredTools: () => FIXED_TOOLS });
export const connectionModule = (): Record<string, unknown> => ({ getDb: () => db.current!, closeDb: () => {}, getDbPath: () => ':memory:' });
