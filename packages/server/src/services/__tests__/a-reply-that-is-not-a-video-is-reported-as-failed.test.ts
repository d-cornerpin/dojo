// A video download that brings no video is never handed on as one: an error message fails the job and the agent is told why, a cut file is fetched again.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';

const told = vi.hoisted(() => vi.fn(async (_opts: { brief: string }) => undefined));
vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/wake-with-notice.js', () => ({ tellAgentAndWake: told, takeJobStartedInFailureTurn: () => false, noteJobStartedIn: () => undefined }));
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getProviderCredential: () => 'test-key' }));

import { runMigrations } from '../../db/migrations.js';
import { enqueueVideoJob } from '../video-job-poller.js';
import { GENERATED_DIR } from '../video-generation.js';
import { freshReplyDb, testDb, AGENT } from '../../agent/v2/__tests__/helpers/reply-sender.js';

let download: (res: http.ServerResponse) => void = () => {};
const provider = http.createServer((req, res) => {
  if (req.url?.endsWith('/content')) { download(res); return; }
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'completed' }));
});

beforeEach(async () => {
  told.mockClear();
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  freshReplyDb(runMigrations);
  const db = testDb();
  db.prepare("INSERT INTO providers (id, name, type, base_url, auth_type) VALUES ('prov', 'Test', 'openai-compatible', ?, 'api_key')")
    .run(`http://127.0.0.1:${(provider.address() as AddressInfo).port}/api`);
  db.prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled) VALUES ('model', 'prov', 'Video', 'api/video', '[\"video_generation\"]', 1)").run();
  db.prepare("INSERT INTO video_jobs (id, agent_id, model_id, provider_id, provider_job_id, prompt, status, attempt_count) VALUES ('vid_bad', ?, 'model', 'prov', 'job-1', 'a beach', 'queued', 0)").run(AGENT);
});

afterEach(async () => {
  provider.closeAllConnections();
  await new Promise((done) => provider.close(done));
});

const saved = (): string[] => fs.existsSync(GENERATED_DIR) ? fs.readdirSync(GENERATED_DIR) : [];

async function failedWith(): Promise<string> {
  const before = saved().length;
  await enqueueVideoJob('vid_bad');
  const row = testDb().prepare("SELECT status, error, asset_path FROM video_jobs WHERE id = 'vid_bad'").get() as { status: string; error: string; asset_path: string | null };
  expect(row).toMatchObject({ status: 'failed', asset_path: null });
  expect(saved()).toHaveLength(before);
  await vi.waitFor(() => expect(told).toHaveBeenCalled());
  expect(told.mock.calls[0][0].brief).toContain(row.error);
  return row.error;
}

describe('a reply that is not a video is reported as failed', () => {
  it('an error message sent with a success status', async () => {
    download = (res) => { res.writeHead(200, { 'content-type': 'application/json' }).end('{"error":"render expired"}'); };
    expect(await failedWith()).toContain('not a video file (application/json): {"error":"render expired"}');
  });

  it('a stored file\'s signed link in that message is not repeated', async () => {
    const link = 'https://files.example.com/clip.mp4?X-Amz-Signature=0123456789abcdef0123456789abcdef';
    download = (res) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ message: 'moved', url: link })); };
    const told = await failedWith();
    expect(told).toContain('moved');
    expect(told).not.toMatch(/files\.example\.com|Signature|0123456789abcdef/);
  });

  it.each([
    ['mp4', Buffer.from('\0\0\0\x20ftypisom')],
    ['mov', Buffer.from('\0\0\0\x14ftypqt  ')],
    ['webm', Buffer.from('1a45dfa39f4286810142f781', 'hex')],
  ])('a real %s is kept whole', async (_format, clip) => {
    download = (res) => { res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(clip); };
    await enqueueVideoJob('vid_bad');
    const row = testDb().prepare("SELECT status, asset_path FROM video_jobs WHERE id = 'vid_bad'").get() as { status: string; asset_path: string };
    expect(row.status).toBe('succeeded');
    expect(fs.readFileSync(row.asset_path)).toEqual(clip);
  });

  it('a file cut off on the way is fetched again, never saved as it arrived', async () => {
    const whole = Buffer.from('\0\0\0\x18ftypmp42-the-whole-clip');
    let asked = 0;
    download = (res) => {
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(whole.length) });
      if (++asked === 1) res.write(whole.subarray(0, 12), () => res.destroy());
      else res.end(whole);
    };
    await enqueueVideoJob('vid_bad');
    const row = testDb().prepare("SELECT status, asset_path FROM video_jobs WHERE id = 'vid_bad'").get() as { status: string; asset_path: string };
    expect(asked).toBe(2);
    expect(row.status).toBe('succeeded');
    expect(fs.readFileSync(row.asset_path)).toEqual(whole);
  });
});
