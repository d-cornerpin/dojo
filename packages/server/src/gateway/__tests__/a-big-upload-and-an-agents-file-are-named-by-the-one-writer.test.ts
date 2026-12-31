// The stored name of an incoming file has ONE maker. A chunked upload's empty unfinished file and a file
// delivered between agents are placed through the upload store's own `storeUnder`, so both land in the
// agent's folder under `<n>_<name>` with the "a taken name takes the next number" guard, exactly like a
// dashboard upload: two starts of one name in the same frozen millisecond cannot share one,
// and an agent-to-agent copy is no longer named `a2a_...` beside the store's rule.
// Driven through the real doors: the upload router's `/start` and `/chunk` routes, and
// `deliverA2AMessage` with a real file on disk, read off the stored `attachments` column.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
const callModelSpy = vi.fn();
const executeToolSpy = vi.fn();
const googleReadMock = vi.fn();
const googleViews = { current: [] as Array<Record<string, unknown>> };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'one-writer-naming', 'dojo.db'),
  };
});
vi.mock('../../agent/model.js', async () => {
  const actual = await vi.importActual<typeof import('../../agent/model.js')>('../../agent/model.js');
  return { ...actual, callModel: (...a: unknown[]) => callModelSpy(...a), getContextWindow: () => 200000 };
});
vi.mock('../../agent/tools/index.js', async () => {
  const actual = await vi.importActual<typeof import('../../agent/tools/index.js')>('../../agent/tools/index.js');
  const { classifyToolResult } = await vi.importActual<typeof import('../../agent/tool-outcome.js')>('../../agent/tool-outcome.js');
  return { ...actual, executeTool: async (...a: unknown[]) => classifyToolResult(await executeToolSpy(...a)) };
});
vi.mock('../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({ handleMessage: async () => undefined }),
}));
vi.mock('../../agent/pending-attachments.js', async () => {
  const actual = await vi.importActual<typeof import('../../agent/pending-attachments.js')>('../../agent/pending-attachments.js');
  return { ...actual, drainPendingAttachments: () => [], drainPendingAttachmentsWithCaptions: async () => [] };
});
vi.mock('../../costs/tracker.js', () => ({ recordCost: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({
  queueEmbedding: vi.fn(), generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  storeEmbedding: async () => { /* not exercised */ }, refreshEmbedding: () => { /* not exercised */ },
}));
vi.mock('../../memory/vector-search.js', () => ({ vectorSearchMany: async () => [{}], vectorSearch: async () => [] }));
vi.mock('../../services/imessage-bridge.js', () => ({
  stripSystemTags: (s: string) => s,
  parseSafeSenders: (raw: string | null) => (raw ? (JSON.parse(raw) as Array<{ address: string }>) : []),
  sendIMessageWithAttachment: vi.fn(), addressesMatch: (a: string, b: string) => a.toLowerCase() === b.toLowerCase(),
  sendAlert: vi.fn(),
  getTurnScopedImRecipient: () => null, getDefaultSender: () => null,
}));
vi.mock('../../memory/compaction.js', async () => {
  const actual = await vi.importActual<typeof import('../../memory/compaction.js')>('../../memory/compaction.js');
  return {
    ...actual,
    checkAndCompact: () => Promise.resolve({ leafCreated: 0, tokensReclaimed: 0 }),
    estimateAssembledTokens: () => ({ total: 1000, summaryTokens: 0, freshTailTokens: 1000, freshTailCount: 1, summaryCount: 0 }),
  };
});
vi.mock('../../config/platform.js', () => ({
  clearPlatformConfigCache: vi.fn(),
  getOwnerName: () => 'TestUser', getPrimaryAgentId: () => 'primary', getPrimaryAgentName: () => 'Primary',
  getPMAgentId: () => 'pm', getPMAgentName: () => 'PM',
  getTrainerAgentId: () => 'trainer', getTrainerAgentName: () => 'Trainer',
  isSetupCompleted: () => true, setPlatformConfig: vi.fn(),
  isPrimaryAgent: (id: string) => id === 'primary', isPMAgent: (id: string) => id === 'pm',
  isTrainerAgent: (id: string) => id === 'trainer',
  getHealerAgentId: () => 'healer', getHealerAgentName: () => 'Healer', isHealerAgent: (id: string) => id === 'healer',
  getDreamerAgentId: () => 'dreamer', getDreamerAgentName: () => 'Dreamer', isDreamerAgent: (id: string) => id === 'dreamer',
  getHouseholdAgentIds: () => [],
  isSystemServiceAgent: () => false,
  getSystemServiceAgentIds: () => [], getDashboardHiddenAgentIds: () => new Set<string>(), isDashboardHiddenAgent: () => false,
}));
vi.mock('../../agent/spawner.js', () => ({ checkTimeouts: vi.fn() }));
vi.mock('../../healer/injury-recovery.js', () => ({ onAgentInjured: vi.fn(), onAgentRecovered: vi.fn(), rehydrateInjuredAgents: vi.fn() }));
vi.mock('../../vault/maintenance.js', () => ({ isContextOverflowError: () => false, recoverDreamerFromContextOverflow: async () => false }));
vi.mock('../../services/capabilities.js', () => ({ removeCapability: vi.fn(), getModelCapabilities: () => ['tools'] }));
vi.mock('../../services/presence.js', () => ({
  getPresence: () => 'present', isImessageConfigured: () => false, setPresence: vi.fn(),
}));
vi.mock('../../router/scorer.js', () => ({ scoreQuery: () => ({ tier: 'standard', scores: [], rawScore: 0, confidence: 0.5, latencyMs: 0 }) }));
vi.mock('../../router/selector.js', () => ({ selectModel: vi.fn(), logRouterDecision: vi.fn(), getSystemModel: () => null }));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  setLogBroadcast: vi.fn(), readLogEntries: () => [],
}));
vi.mock('../../google/client.js', () => ({ googleRead: (...a: unknown[]) => googleReadMock(...a) }));
vi.mock('../../google/auth.js', async () => {
  const actual = await vi.importActual<typeof import('../../google/auth.js')>('../../google/auth.js');
  return { ...actual, listGoogleAccountViews: () => googleViews.current };
});
vi.mock('../../services/image-gen-model.js', () => ({ getEffectiveImageGenModel: () => ({ modelId: 'm', providerId: 'p' }) }));
vi.mock('../../services/image-generation.js', () => ({
  generateImage: async () => ({ ok: false, code: 'HTTP', error: 'HTTP 500 from the image provider' }),
}));

import { runMigrations } from '../../db/migrations.js';
import { deliverA2AMessage } from '../../agent/a2a-transport.js';
import { homeDir } from '../../home.js';
import { uploadRouter } from '../routes/upload.js';
import { UPLOAD_DIR } from '../upload-store.js';

// Mounted the way the real gateway mounts it, so every request takes the route's real path.
const app = new Hono();
app.route('/api/upload', uploadRouter);

// ── the world ────────────────────────────────────────────────────────────────────────────

const AGENT = 'primary';
const PEER = 'peer-agent';
let image: Buffer | null = null;
function freshDb(): Database.Database {
  if (!image) {
    const s = new Database(':memory:');
    mockDb.current = s;
    runMigrations();
    image = s.serialize();
    s.close();
  }
  const db = new Database(image);
  db.pragma('foreign_keys = ON');
  return db;
}

/** Source files live under the private test home, never the real one. */
let srcDir = '';

beforeEach(() => {
  const db = freshDb();
  mockDb.current = db;
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
              VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
              VALUES ('peer-agent', 'Peer', 'm', 'idle', '{}', 'sensei')`).run();
  srcDir = fs.mkdtempSync(path.join(homeDir(), 'one-writer-src-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  mockDb.current?.close();
  mockDb.current = null;
  if (srcDir) fs.rmSync(srcDir, { recursive: true, force: true });
  srcDir = '';
});

type StoredAttachment = { fileId: string; filename: string; path: string };

describe('a big upload and an agent\'s file are named by the one writer', () => {
  it('two chunked starts of one name in the same millisecond each finish into their own file with their own bytes', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    try {
      const start = async (): Promise<string> => {
        const res = await app.request('/api/upload/start/agent-big', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: 'movie.bin', mimeType: 'application/octet-stream', size: 5 }),
        });
        expect(res.status).toBe(200);
        return ((await res.json()) as { data: { uploadId: string } }).data.uploadId;
      };
      const firstId = await start();
      const secondId = await start();
      expect(firstId).not.toBe(secondId);

      const put = async (uploadId: string, bytes: string): Promise<string> => {
        const res = await app.request(`/api/upload/chunk/agent-big/${uploadId}/0`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
        expect(res.status).toBe(200);
        return ((await res.json()) as { data: StoredAttachment }).data.path;
      };
      const first = await put(firstId, 'first');
      const second = await put(secondId, 'other');

      expect(first).not.toBe(second);
      expect(path.basename(first)).toMatch(/^\d+_movie\.bin$/);
      expect(fs.readFileSync(first, 'utf8')).toBe('first');
      expect(fs.readFileSync(second, 'utf8')).toBe('other');
    } finally {
      fs.rmSync(path.join(UPLOAD_DIR, 'agent-big'), { recursive: true, force: true });
    }
  });

  it('rolls back a streamed piece that overshoots or disconnects', async () => {
    const start = await app.request('/api/upload/start/agent-big', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'piece.bin', size: 4 }),
    });
    const { uploadId } = (await start.json()).data;
    const put = (index: number, chunks: string[]) => app.request(`/api/upload/chunk/agent-big/${uploadId}/${index}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
      body: new ReadableStream({ pull(c) {
        const next = chunks.shift();
        if (next === '!') throw Error('disconnect');
        if (next) c.enqueue(Buffer.from(next)); else c.close();
      } }, { highWaterMark: 0 }), duplex: 'half',
    } as RequestInit);
    try {
      expect((await put(0, ['ab'])).status).toBe(200);
      expect((await put(1, ['x', 'yz'])).status).toBe(400);
      expect((await put(1, ['x', '!'])).status).toBe(500);
      const done = await put(1, ['c', 'd']);
      expect(fs.readFileSync((await done.json()).data.path, 'utf8')).toBe('abcd');
    } finally { fs.rmSync(path.join(UPLOAD_DIR, 'agent-big'), { recursive: true, force: true }); }
  });

  it('a chunk that arrives twice at once is written once', async () => {
    const start = await app.request('/api/upload/start/agent-big', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'halves.bin', size: 4 }),
    });
    const { uploadId } = ((await start.json()) as { data: { uploadId: string } }).data;
    const put = (index: number, bytes: string) => {
      return app.request(`/api/upload/chunk/agent-big/${uploadId}/${index}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
    };
    try {
      const twice = await Promise.all([put(0, 'ab'), put(0, 'ab')]);
      expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
      const res = await put(1, 'cd');
      expect(fs.readFileSync(((await res.json()) as { data: StoredAttachment }).data.path, 'utf8')).toBe('abcd');
    } finally {
      fs.rmSync(path.join(UPLOAD_DIR, 'agent-big'), { recursive: true, force: true });
    }
  });

  it('a file sent between agents lands in the receiver\'s folder under <digits>_<name>, like a dashboard upload', async () => {
    const srcFile = path.join(srcDir, 'notes.txt');
    fs.writeFileSync(srcFile, 'hello from a peer');

    const sent = await deliverA2AMessage({
      intent: 'FYI',
      threadId: '7e1f2a3b-0000-4000-8000-0000000000f7',
      requiresResponse: false,
      toAgent: AGENT,
      fromAgent: PEER,
      payload: 'notes for you',
      attachPaths: [srcFile],
    });
    expect(sent.delivered).toBe(true);

    const row = mockDb.current!
      .prepare('SELECT attachments FROM messages WHERE id = ?')
      .get(sent.messageId!) as { attachments: string };
    const stored = JSON.parse(row.attachments) as StoredAttachment[];
    expect(stored).toHaveLength(1);
    expect(stored[0].filename).toBe('notes.txt');
    expect(path.dirname(stored[0].path)).toBe(path.join(UPLOAD_DIR, AGENT));
    expect(path.basename(stored[0].path)).toMatch(/^\d+_notes\.txt$/);
    expect(fs.readFileSync(stored[0].path, 'utf8')).toBe('hello from a peer');

    fs.rmSync(path.join(UPLOAD_DIR, AGENT), { recursive: true, force: true });
  });
});
