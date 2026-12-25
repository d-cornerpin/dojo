// A real attachment id of the wrong kind is refused by name before its file goes to a video or speech service.

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from '../../../../db/migrations.js';

const mockDb: { current: Database.Database | null } = { current: null };
const submitVideo = vi.hoisted(() => vi.fn());
const transcribe = vi.hoisted(() => vi.fn());
vi.mock('../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn() }));
vi.mock('../../util.js', async (orig) => ({ ...(await orig()), auditLog: vi.fn() }));
vi.mock('../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../services/video-gen-model.js', () => ({ getEffectiveVideoGenModel: () => ({ modelId: 'v', providerId: 'p', apiModelId: 'x' }) }));
vi.mock('../../../../services/video-generation.js', () => ({ submitVideoJob: submitVideo }));
vi.mock('../../../../services/transcription.js', async (orig) => ({ ...(await orig<object>()), transcribeAudio: transcribe }));

import { mediaHandlers } from '../media.js';

beforeAll(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const file = { fileId: 'doc-1', filename: 'statement.pdf', mimeType: 'application/pdf', path: fileURLToPath(import.meta.url) };
  mockDb.current.exec("INSERT INTO agents (id, name, status) VALUES ('a1', 'Helper', 'idle')");
  mockDb.current.prepare("INSERT INTO messages (id, agent_id, role, content, attachments, created_at) VALUES ('m1', 'a1', 'user', 'here', ?, 1)")
    .run(JSON.stringify([file, { ...file, fileId: 'pic-1', filename: 'garden.heic', mimeType: 'image/heic' }]));
});

const call = (name: string, args: Record<string, unknown>) =>
  mediaHandlers[name]({ agentId: 'a1', name, args, callId: 'c', toolCall: {} as never });

describe('a document named as media', () => {
  it('is not sent as a video reference', async () => {
    const r = await call('video_create', { description: 'a cat', duration_seconds: 5, aspect_ratio: '16:9', resolution: '720p', ref_image_attachment_id: 'doc-1' });
    expect(r.content).toContain('"statement.pdf" (attachment doc-1) is not a picture');
    expect(submitVideo).not.toHaveBeenCalled();
  });

  it('is not what a HEIC picture is taken for', async () => {
    submitVideo.mockResolvedValueOnce({ ok: false, error: 'the service is closed' });
    await call('video_create', { description: 'a cat', duration_seconds: 5, aspect_ratio: '16:9', resolution: '720p', ref_image_attachment_id: 'pic-1' });
    expect(submitVideo).toHaveBeenCalledOnce();
    submitVideo.mockClear();
  });

  it('is not sent to be transcribed', async () => {
    const r = await call('transcribe_audio', { attachment_id: 'doc-1' });
    expect(r.content).toContain('"statement.pdf" (attachment doc-1) is not a recording or a video');
    expect(transcribe).not.toHaveBeenCalled();
  });
});
