// Shrinking or converting a picture runs beside the server: other work goes on meanwhile, only the one reply waits,
// and the picture that comes out is the one `sips` makes. Driven through the upload store and the assemble step.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));

import { dojoDir } from '../../home.js';
import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { saveUpload } from '../../gateway/upload-store.js';
import { injectAttachmentBlocks } from '../v2/steps/assemble/attachments.js';
import type { LaneMessage } from '../../memory/lanes.js';

/** A large colour picture (2400 px square) as PNG bytes. */
function largePng(): Buffer {
  const side = 2400;
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2], 8);
  const row = Buffer.alloc(1 + side * 3, 120);
  row[0] = 0;
  const pixels = deflateSync(Buffer.concat(Array.from({ length: side }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}
const sips = (...args: string[]): void => { execFileSync('/usr/bin/sips', args, { stdio: 'pipe' }); };

let dir: string;
let big: string;
let expected: Buffer;
let n = 0;

beforeAll(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.exec(`INSERT INTO agents (id, name, status, config, classification) VALUES ('primary', 'Primary', 'idle', '{}', 'sensei');`);
  dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'picture-free-'));
  big = path.join(dir, 'big.png');
  fs.writeFileSync(big, largePng());
  const made = path.join(dir, 'expected.jpg');
  sips('-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', '1568', big, '--out', made);
  expected = fs.readFileSync(made);
});
afterAll(() => { mockDb.current?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** The work's result, and whether something else waiting for the server got its turn before the work was done. */
async function meanwhile<T>(work: () => Promise<T>): Promise<{ result: T; othersRan: boolean }> {
  let othersRan = false;
  setImmediate(() => { othersRan = true; });
  const result = await work();
  return { result, othersRan };
}

type Block = { type: string; text?: string; source?: { media_type: string; data: string } };
async function shown(file: string, mimeType: string, ...more: string[]): Promise<Block[]> {
  const id = `r-${++n}`;
  insertMessage({ id, agentId: 'primary', role: 'user', content: 'look', turnNumber: 1 });
  mockDb.current!.prepare('UPDATE messages SET attachments = ? WHERE id = ?').run(JSON.stringify([file, ...more].map((f) => (
    { fileId: id, filename: path.basename(f), mimeType, size: fs.statSync(f).size, path: f, category: 'image' }))), id);
  const messages: LaneMessage[] = [{ role: 'user', content: 'look', attachmentRows: [id] }];
  await injectAttachmentBlocks(messages, 'primary');
  return messages[0].content as unknown as Block[];
}

describe('the server goes on while a picture is prepared', () => {
  it('shrinking a large picture for a model', async () => {
    const { result, othersRan } = await meanwhile(() => shown(big, 'image/png'));
    expect(othersRan).toBe(true);
    expect(result[1].source!.media_type).toBe('image/jpeg');
    expect(Buffer.from(result[1].source!.data, 'base64').equals(expected)).toBe(true);
  });

  it('converting an uploaded phone photo', async () => {
    const heic = path.join(dir, 'photo.heic');
    sips('-s', 'format', 'heic', big, '--out', heic);
    const { result, othersRan } = await meanwhile(() => saveUpload('primary', 'photo.heic', 'image/heic', fs.readFileSync(heic)));
    expect(othersRan).toBe(true);
    expect(result).toMatchObject({ filename: 'photo.jpg', mimeType: 'image/jpeg' });
    expect(fs.readFileSync(result!.path).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(result!.size).toBe(fs.statSync(result!.path).size);
  });

  it('two turns preparing the same picture at once both get it whole', async () => {
    const copy = path.join(dir, 'twice.png');
    fs.copyFileSync(big, copy);
    for (const blocks of await Promise.all([shown(copy, 'image/png'), shown(copy, 'image/png')])) {
      expect(Buffer.from(blocks[1].source!.data, 'base64').equals(expected)).toBe(true);
    }
  });

  it('a slow picture keeps its place before a quick one, and only the finished copy is left', async () => {
    const small = path.join(dir, 'small.png');
    const slow = path.join(dir, 'slow.png');
    fs.copyFileSync(big, slow);
    sips('-Z', '64', big, '--out', small);
    const kept = (): string[] => fs.readdirSync(dojoDir('tmp', 'model-pictures'));
    const before = fs.existsSync(dojoDir('tmp', 'model-pictures')) ? kept().length : 0;
    const blocks = await shown(slow, 'image/png', small);
    expect(blocks.slice(1).map((b) => Buffer.from(b.source!.data, 'base64').equals(expected))).toEqual([true, false]);
    expect(Buffer.from(blocks[2].source!.data, 'base64').equals(fs.readFileSync(small))).toBe(true);
    expect(kept()).toHaveLength(before + 1);
    expect(kept().every((f) => /^[0-9a-f]{64}\.jpg$/.test(f))).toBe(true);
  });

  it('a picture that cannot be converted is still said to be so', async () => {
    const broken = path.join(dir, 'broken.heic');
    fs.writeFileSync(broken, 'not a picture');
    const blocks = await shown(broken, 'image/heic');
    expect(blocks[1].text).toContain('could not be processed');
  });
});
