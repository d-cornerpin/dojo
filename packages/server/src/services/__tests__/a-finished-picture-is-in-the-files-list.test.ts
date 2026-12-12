// A finished picture is in the files list: deliverMedia registers the COPIED file under the agent's uploads in
// shared_files, so the Files page can list what the agent made. An SVG is registered once, not twice.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import realOs from 'node:os';
import path from 'node:path';

// The platform resolves `~/.dojo` in exactly one place, src/home.ts, so that is what a test redirects.
vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-files-list-test');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../work/ask-settlement.js', () => ({ settleAskOnAsyncResult: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {},
}));

import { runMigrations } from '../../db/migrations.js';
import { deliverMedia } from '../media-delivery.js';

const FAKE_HOME = path.join((process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir()), 'dojo-files-list-test');

beforeEach(() => {
  fs.rmSync(FAKE_HOME, { recursive: true, force: true });
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES ('a1', 'Agent One', 'idle')").run();
});
afterEach(() => {
  fs.rmSync(FAKE_HOME, { recursive: true, force: true });
  mockDb.current?.close();
  mockDb.current = null;
});

function writeSourceFile(name: string, content: string): string {
  const src = path.join(FAKE_HOME, 'source', name);
  fs.mkdirSync(path.dirname(src), { recursive: true });
  fs.writeFileSync(src, content);
  return src;
}

function sharedFileRows(agentId = 'a1'): Array<{ file_path: string; mime_type: string; size: number }> {
  return mockDb.current!.prepare('SELECT file_path, mime_type, size FROM shared_files WHERE agent_id = ?').all(agentId) as never;
}

describe('a finished picture is in the files list', () => {
  it('a delivered picture registers its copied file once, with the agent, the mime and the size', async () => {
    const src = writeSourceFile('picture.png', 'fake-png-bytes');
    await deliverMedia({
      kind: 'image', agentId: 'a1', jobId: 'gen_abc123', title: null,
      files: [{ filePath: src, mimeType: 'image/png', sizeBytes: fs.statSync(src).size }],
      conversationId: null, requestMessageId: null,
    });
    const rows = sharedFileRows();
    expect(rows).toHaveLength(1);
    // The registered path is the copy under the agent's uploads, not the generated source.
    expect(rows[0].file_path).not.toBe(src);
    expect(rows[0].file_path.startsWith(path.join(FAKE_HOME, '.dojo', 'uploads', 'a1'))).toBe(true);
    expect(fs.existsSync(rows[0].file_path)).toBe(true);
    expect(rows[0].mime_type).toBe('image/png');
    expect(rows[0].size).toBe(fs.statSync(src).size);
  });

  it('a delivered SVG leaves exactly one row, not two', async () => {
    const src = writeSourceFile('drawing.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    await deliverMedia({
      kind: 'image', agentId: 'a1', jobId: 'gen_abc123', title: null,
      files: [{ filePath: src, mimeType: 'image/svg+xml', sizeBytes: fs.statSync(src).size }],
      conversationId: null, requestMessageId: null,
    });
    expect(sharedFileRows()).toHaveLength(1);
  });

  it('a delivered video registers one row with the video mime', async () => {
    const src = writeSourceFile('clip.mp4', 'fake-mp4-bytes');
    await deliverMedia({
      kind: 'video', agentId: 'a1', jobId: 'vid_abc123', title: null,
      files: [{ filePath: src, mimeType: 'video/mp4', sizeBytes: fs.statSync(src).size }],
      conversationId: null, requestMessageId: null,
    });
    const rows = sharedFileRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].mime_type).toBe('video/mp4');
    expect(rows[0].size).toBe(fs.statSync(src).size);
  });
});
