// An iPhone file has the same writer as an upload: a picture and a voice memo texted over iMessage land in the
// agent's upload folder under the store's own name, and fetching the same attachments again saves them again under the next free names (the same writer).

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

vi.mock('../../services/imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../../services/imessage-run.js')>()),
  getImsgPath: () => null,
}));

import { UPLOAD_DIR, type UploadedFile } from '../upload-store.js';
import { fetchImessageAttachments } from '../../services/imessage-attachments.js';

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'iphone-writer-'));
const AGENT = 'agent-iphone';
const stored: UploadedFile[] = [];
let chatDb: Database.Database;

beforeAll(() => {
  fs.writeFileSync(path.join(SCRATCH, 'shot.png'), 'png-bytes');
  fs.writeFileSync(path.join(SCRATCH, 'memo.caf'), 'caf-bytes');
  chatDb = new Database(':memory:');
  chatDb.exec(`CREATE TABLE attachment(ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT, transfer_name TEXT);
    CREATE TABLE message_attachment_join(message_id INTEGER, attachment_id INTEGER);`);
  const ins = chatDb.prepare('INSERT INTO attachment(ROWID, filename, mime_type, transfer_name) VALUES (?, ?, ?, ?)');
  ins.run(1, path.join(SCRATCH, 'shot.png'), 'image/png', 'shot.png');
  ins.run(2, path.join(SCRATCH, 'memo.caf'), '', 'memo.caf');
  chatDb.prepare('INSERT INTO message_attachment_join VALUES (1, 1), (1, 2)').run();
});

afterAll(() => {
  chatDb.close();
  for (const file of stored) fs.rmSync(file.path, { force: true });
  fs.rmSync(SCRATCH, { recursive: true, force: true });
});

describe('an iPhone file is saved by the same writer as an upload', () => {
  it('stores a picture and a typeless voice memo under the store name, twice over on a second fetch', async () => {
    const first = (await fetchImessageAttachments(chatDb, 1, AGENT)).uploadedFiles;
    stored.push(...first);
    expect(first).toHaveLength(2);
    for (const file of first) {
      expect(path.dirname(file.path)).toBe(path.join(UPLOAD_DIR, AGENT));
      expect(path.basename(file.path)).toMatch(/^\d+_[a-z]+\.(png|caf)$/);
    }
    expect(first[0]).toMatchObject({ filename: 'shot.png', category: 'image' });
    expect(first[1]).toMatchObject({ filename: 'memo.caf', category: 'audio', mimeType: 'audio/mpeg' });

    const second = (await fetchImessageAttachments(chatDb, 1, AGENT)).uploadedFiles;
    stored.push(...second);
    expect(second).toHaveLength(2);
    for (const file of second) expect(first.map((f) => f.path)).not.toContain(file.path);
  });
});
