import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

vi.mock('../../config/loader.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getProviderCredential: () => 'test-key',
}));

vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: vi.fn(async () => undefined) }));

import { runMigrations } from '../../db/migrations.js';
import '../../costs/tracker.js';

const AGENT = 'a5-media-agent';
const MODEL = 'model-media';
const PROVIDER = 'prov-media';

const realFetch = globalThis.fetch;

function answerWith(handler: (url: string) => Response | Promise<Response>): void {
  globalThis.fetch = vi.fn(async (input: unknown) => handler(String(input))) as unknown as typeof globalThis.fetch;
}

const json = (body: unknown) => new Response(JSON.stringify(body), {
  status: 200, headers: { 'content-type': 'application/json' },
});

function seed(): void {
  const db = mockDb.current!;
  db.prepare(
    `INSERT INTO providers (id, name, type, base_url, auth_type) VALUES (?, 'Test', 'openai-compatible', 'https://example.test/api', 'api_key')`,
  ).run(PROVIDER);
  db.prepare(
    `INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled, pricing_unit, cost_per_unit)
     VALUES (?, ?, 'Media', 'api/media', '["image_generation","audio_generation","video_generation","transcription"]', 1, 'second', 0.1)`,
  ).run(MODEL, PROVIDER);
  db.prepare(
    `INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Helper', 'idle', '1970-01-01')`,
  ).run(AGENT);
}

let STATUS: Record<string, unknown> = {};

function queueJob(): void {
  mockDb.current!.prepare(`
    INSERT INTO video_jobs (id, agent_id, model_id, provider_id, provider_job_id, prompt, status, attempt_count, duration_seconds)
    VALUES ('vid_len', ?, ?, ?, 'prov-job-1', 'a cat', 'queued', 0, 8)
  `).run(AGENT, MODEL, PROVIDER);
}

function videoRow(): { status: string; duration_seconds: number | null; cost_usd: number | null } {
  return mockDb.current!.prepare('SELECT status, duration_seconds, cost_usd FROM video_jobs WHERE id = ?')
    .get('vid_len') as { status: string; duration_seconds: number | null; cost_usd: number | null };
}

/** Runs the real poll loop to its end: the first poll answers `completed`, so the loop ends on the finished row. */
async function driveToSuccess(): Promise<void> {
  answerWith((url) => url.endsWith('/content')
    ? new Response(Buffer.from('\0\0\0\x18ftypmp42'), { status: 200 })
    : json(STATUS));
  const { enqueueVideoJob } = await import('../video-job-poller.js');
  await enqueueVideoJob('vid_len');
}

beforeEach(() => {
  vi.resetModules();
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  seed();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a finished video is priced from the provider length, else the asked length', () => {
  it('no reported length: the asked length prices it', async () => {
    STATUS = { status: 'completed' };
    queueJob();
    await driveToSuccess();

    const row = videoRow();
    expect(row.status, 'the render still has to reach the success path').toBe('succeeded');
    expect(row.duration_seconds).toBe(8);
    expect(row.cost_usd).toBeCloseTo(0.8);
  });

  it('a reported length wins', async () => {
    STATUS = { status: 'completed', duration_seconds: 4 };
    queueJob();
    await driveToSuccess();

    const row = videoRow();
    expect(row.status, 'the render still has to reach the success path').toBe('succeeded');
    expect(row.duration_seconds).toBe(4);
    expect(row.cost_usd).toBeCloseTo(0.4);
  });
});

describe('a video that finishes during a later turn', () => {
  it('is not charged to that turn', async () => {
    const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
    Object.assign(openTurnContext(AGENT), { turnNumber: 7, modelRequestId: 'req-later' });
    STATUS = { status: 'completed' };
    queueJob();
    await driveToSuccess();
    endTurnContext(AGENT);
    expect(mockDb.current!.prepare('SELECT turn_number, request_id FROM cost_records').all()).toEqual([{ turn_number: null, request_id: null }]);
  });
});

describe('a video priced per clip', () => {
  it('is booked once, whatever its length', async () => {
    mockDb.current!.exec("UPDATE models SET pricing_unit = 'item', cost_per_unit = 2");
    STATUS = { status: 'completed' };
    queueJob();
    await driveToSuccess();

    expect(videoRow()).toMatchObject({ duration_seconds: 8, cost_usd: 2 });
    expect(mockDb.current!.prepare('SELECT cost_usd FROM cost_records').all()).toEqual([{ cost_usd: 2 }]);
  });
});

describe('a finished video whose download fails for a moment', () => {
  const costRows = () => mockDb.current!.prepare('SELECT COUNT(*) AS n FROM cost_records').get() as { n: number };
  const download = async (...statuses: number[]) => {
    STATUS = { status: 'completed' };
    queueJob();
    answerWith((url) => {
      if (!url.endsWith('/content')) return json(STATUS);
      const status = statuses.shift() ?? 200;
      return new Response(Buffer.from('\0\0\0\x18ftypmp42'), { status });
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { enqueueVideoJob } = await import('../video-job-poller.js');
    let done = false;
    const loop = enqueueVideoJob('vid_len').then(() => { done = true; });
    while (!done) await vi.advanceTimersByTimeAsync(5_000);
    await loop;
    vi.useRealTimers();
  };

  it('is fetched again, delivered, and recorded once', async () => {
    await download(503);
    expect(videoRow().status).toBe('succeeded');
    expect(costRows().n).toBe(1);
  });

  it('that can never be fetched is still recorded as spent', async () => {
    await download(404);
    expect(videoRow().status).toBe('failed');
    expect(costRows().n).toBe(1);
  });
});
