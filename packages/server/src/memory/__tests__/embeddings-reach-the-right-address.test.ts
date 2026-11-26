// The embedding request reaches the Ollama address; an old stored setting for another provider reads as the local default.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: { current: null as Database.Database | null } }));

vi.mock('../../logger.js', () => ({
  createLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
}));
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!h.db.current) throw new Error('test DB not initialized');
    return h.db.current;
  },
}));

const realFetch = globalThis.fetch;
let requested: string[];
let models: string[];

function configure(config: Record<string, unknown>): void {
  h.db.current!.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)").run(JSON.stringify(config));
}

async function embedAndReturnUrl(): Promise<string> {
  const { generateEmbedding } = await import('../embeddings.js');
  await generateEmbedding('some text to embed');
  expect(requested).toHaveLength(1);
  return requested[0];
}

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT);');
  h.db.current = db;
  requested = [];
  models = [];
  globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    requested.push(String(url));
    models.push(JSON.parse(String(init?.body)).model);
    return new Response(JSON.stringify({ embedding: [0.1, 0.2] }), { status: 200 });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  h.db.current?.close();
  h.db.current = null;
  globalThis.fetch = realFetch;
});

describe('the Ollama embedding address', () => {
  it('is still {base}/api/embeddings', async () => {
    configure({ provider: 'ollama', model: 'nomic-embed-text', baseUrl: 'http://box.example.test:11434/' });
    expect(await embedAndReturnUrl()).toBe('http://box.example.test:11434/api/embeddings');
  });

  it('falls back to the local default when an old stored setting names another provider', async () => {
    configure({ provider: 'openai', model: 'hosted-embedder', baseUrl: 'http://box.example.test:8000/v1' });
    expect(await embedAndReturnUrl()).toBe('http://localhost:11434/api/embeddings');
    expect(models).toEqual(['nomic-embed-text']);
  });
});
