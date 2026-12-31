// A model that writes its calls as text types into a page: its next turn still reads the words it typed, the log does not.
import { expect, it, vi } from 'vitest';
import { browserPages } from '../../../../tools/__tests__/browser-pages.js';
import { MAIN } from '../../../../tools/__tests__/scratch-dojo.js';

const logged = vi.hoisted((): string[] => []);
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../../logger.js', async (orig) => {
  const keep = (...line: unknown[]) => { logged.push(JSON.stringify(line)); };
  return { ...(await orig<object>()), createLogger: () => ({ debug: keep, info: keep, warn: keep, error: keep }) };
});
vi.mock('../../../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));
vi.mock('../../../../../memory/embeddings.js', async (orig) => ({ ...(await orig<object>()), queueEmbedding: () => {}, generateEmbedding: async () => new Float32Array([1, 0, 0, 0]) }));

const asked: string[] = [], says: string[] = [];
const { open, page, address } = await browserPages({
  '/': '<label>City <input id=a></label>',
  '/v1/chat/completions': (req, res) => {
    let body = '';
    req.on('data', (d) => { body += String(d); }).on('end', () => {
      asked.push(body);
      const piece = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(piece({ content: says.shift() ?? 'Done.' }, null) + piece({}, 'stop') + 'data: [DONE]\n\n');
    });
  },
});

it('the next turn holds the typed text, the log its length', async () => {
  const { getDb } = await import('../../../../../db/connection.js');
  const { submitUserMessage } = await import('../../../../../gateway/routes/chat.js');
  const { runV2Turn } = await import('../../../loop.js');
  getDb().prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES ('p', 'P', 'openai-compatible', ?, 'none', 1)").run(address('/v1'));
  getDb().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'M', 'm-1', '["text"]', 200000, 1)`).run();
  getDb().prepare("UPDATE agents SET model_id = 'm', always_loaded_tools = '[\"web_browse\"]' WHERE id = ?").run(MAIN);
  await open('/');
  const call = { action: 'type', name: 'City', text: 'zq9-own-words' };
  says.push(`On it.\n<tool_call>\n<name>web_browse</name>\n<arguments>\n${JSON.stringify(call)}\n</arguments>\n</tool_call>`, 'The city is filled in.');
  await submitUserMessage(MAIN, 'Fill in the city.');
  await runV2Turn(MAIN);
  expect(await page().locator('#a').inputValue()).toBe('zq9-own-words');
  await submitUserMessage(MAIN, 'What did you type there?');
  await runV2Turn(MAIN);
  expect(asked.at(-1)).toContain('What did you type there?');
  expect(asked.at(-1)).toContain('zq9-own-words');
  expect(logged.join('\n')).toContain('<text, 13 characters>');
  expect(logged.join('\n')).not.toContain('zq9');
}, 60_000);
