// A picture the agent read with `file_read` is stored as a reference to its file, not as its bytes. When the
// history is assembled, the newest kept picture is read back from its file so the provider sees the picture;
// a file gone or changed since the read becomes the note an older picture gets.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { assembleContext } from '../assembler.js';

// `imagePixelDimensions` reads only the magic bytes and the IHDR dimensions at offsets 16 and 20; the rest
// of the buffer is entropy we control, so the byte size cannot move the expected cost.
function fakePng(w: number, h: number, kiloBytes: number): Buffer {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(w, 16);
  header.writeUInt32BE(h, 20);
  return Buffer.concat([header, crypto.randomBytes(kiloBytes * 1024)]);
}

let fresh: Buffer | null = null;
let dir: string;
beforeEach(() => {
  if (!fresh) {
    mockDb.current = new Database(':memory:');
    runMigrations();
    fresh = mockDb.current.serialize();
  }
  const db = mockDb.current = new Database(fresh);
  db.exec(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key');
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1);
    INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei');
    INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at) VALUES ('conv-dash', 'primary', 'dashboard', NULL, 'owner', datetime('now'));`);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pic-ref-'));
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; fs.rmSync(dir, { recursive: true, force: true }); });

type Block = Record<string, unknown>;
const use = (id: string): Block => ({ type: 'tool_use', id, name: 'file_read', input: { path: '/photo.png' } });
const pictureResult = (id: string, source: Record<string, unknown>): Block => ({
  type: 'tool_result',
  tool_use_id: id,
  content: [{ type: 'text', text: 'read: photo.png' }, { type: 'image', source }],
});

let n = 0;
function row(role: 'user' | 'assistant' | 'tool', content: string | Block[]): void {
  insertMessage({
    id: `r-${++n}`, agentId: 'primary', role, turnNumber: 1, channel: 'dashboard', senderId: 'owner', conversationId: 'conv-dash',
    content: typeof content === 'string' ? content : JSON.stringify(content),
    ...(role === 'user' ? { inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }) } : {}),
  });
}

type Assembled = Awaited<ReturnType<typeof assembleContext>>['messages'];
const assemble = async (): Promise<Assembled> => (await assembleContext('primary', 'm')).messages;
// Every image source the assembled history carries, whether it sits at the top of a message or inside a
// tool_result block.
const imageSources = (ms: Assembled): Array<Record<string, unknown>> => ms.flatMap((m) => {
  if (typeof m.content === 'string') return [];
  return (m.content as Array<Record<string, unknown>>).flatMap((b) => {
    if (b.type === 'image') return [b.source as Record<string, unknown>];
    if (b.type === 'tool_result' && Array.isArray(b.content)) {
      return (b.content as Array<Record<string, unknown>>).filter((x) => x.type === 'image').map((x) => x.source as Record<string, unknown>);
    }
    return [];
  });
});

const writePng = (bytes: number): { file: string; png: Buffer; source: Record<string, unknown> } => {
  const png = fakePng(640, 480, bytes);
  const file = path.join(dir, 'photo.png');
  fs.writeFileSync(file, png);
  return { file, png, source: { type: 'path', path: file, media_type: 'image/png', width: 640, height: 480, bytes: png.length } };
};

describe('a picture kept by reference is shown again from its file', () => {
  beforeEach(() => { n = 0; });

  it('the newest read is shown again as the picture in its file', async () => {
    const { png, source } = writePng(1);
    row('user', 'read the photo');
    row('assistant', [use('read-1')]);
    row('tool', [pictureResult('read-1', source)]);
    row('assistant', 'photo read');

    const sources = imageSources(await assemble());
    expect(sources).toHaveLength(1);
    expect(sources[0].type).toBe('base64');
    expect(sources[0].media_type).toBe('image/png');
    expect(Buffer.from(String(sources[0].data), 'base64').equals(png)).toBe(true);
  });

  it('two reads: only the newer is an image, the older is the note', async () => {
    const { png, source } = writePng(1);
    row('user', 'read the photo twice');
    row('assistant', [use('first')]);
    row('tool', [pictureResult('first', source)]);
    row('assistant', [use('second')]);
    row('tool', [pictureResult('second', source)]);
    row('assistant', 'both read');

    const out = await assemble();
    const sources = imageSources(out);
    expect(sources).toHaveLength(1);
    expect(Buffer.from(String(sources[0].data), 'base64').equals(png)).toBe(true);
    expect(JSON.stringify(out)).toContain('image previously loaded, call file_read again on the same path');
  });

  it('the file deleted before assembly: the note, and no image', async () => {
    const { file, source } = writePng(1);
    row('user', 'read the photo');
    row('assistant', [use('read-1')]);
    row('tool', [pictureResult('read-1', source)]);
    fs.rmSync(file);

    const out = await assemble();
    expect(imageSources(out)).toHaveLength(0);
    expect(JSON.stringify(out)).toContain('gone or changed since it was read');
  });

  it('a picture larger than the model takes is shown smaller, and nothing is written beside it', async () => {
    const file = path.join(dir, 'photo.png');
    const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
    fs.writeFileSync(file, tiny);
    execFileSync('/usr/bin/sips', ['-z', '2400', '2400', file], { stdio: 'pipe' });
    row('user', 'read the photo');
    row('assistant', [use('read-1')]);
    row('tool', [pictureResult('read-1', { type: 'path', path: file, media_type: 'image/png', width: 2400, height: 2400, bytes: fs.statSync(file).size })]);

    const [source] = imageSources(await assemble());
    expect(source.media_type).toBe('image/jpeg');
    const shown = path.join(dir, 'shown.jpg');
    fs.writeFileSync(shown, Buffer.from(String(source.data), 'base64'));
    expect(execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', shown], { encoding: 'utf-8' })).toContain('1568');
    expect(fs.readdirSync(dir).sort()).toEqual(['photo.png', 'shown.jpg']);
  });
});
