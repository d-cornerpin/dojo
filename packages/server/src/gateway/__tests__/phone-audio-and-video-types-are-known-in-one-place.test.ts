// Phone audio and video formats are named in one place: the upload store knows .caf, .amr and .3gp, and the
// iMessage bridge asks it for the category and the type a file with none gets.

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

vi.mock('../../services/imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../../services/imessage-run.js')>()),
  getImsgPath: () => null,
}));

import { saveUpload } from '../upload-store.js';
import { fetchImessageAttachments } from '../../services/imessage-attachments.js';

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-media-'));
let chatDb: Database.Database;

beforeAll(() => {
  fs.writeFileSync(path.join(SCRATCH, 'memo.caf'), 'caf-bytes');
  fs.writeFileSync(path.join(SCRATCH, 'clip.3gp'), '3gp-bytes');
  chatDb = new Database(':memory:');
  chatDb.exec(`CREATE TABLE attachment(ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT, transfer_name TEXT);
    CREATE TABLE message_attachment_join(message_id INTEGER, attachment_id INTEGER);`);
  const ins = chatDb.prepare('INSERT INTO attachment(ROWID, filename, mime_type, transfer_name) VALUES (?, ?, ?, ?)');
  ins.run(1, path.join(SCRATCH, 'memo.caf'), '', 'memo.caf');
  ins.run(2, path.join(SCRATCH, 'clip.3gp'), '', 'clip.3gp');
  chatDb.prepare('INSERT INTO message_attachment_join VALUES (1, 1), (2, 2)').run();
});

afterAll(() => { chatDb.close(); fs.rmSync(SCRATCH, { recursive: true, force: true }); });

describe('a phone file posted to the upload route with no type', () => {
  it('a .caf voice memo is saved as audio', async () => {
    const saved = await saveUpload('agent-phone', 'memo.caf', '', Buffer.from('caf-bytes'));
    expect(saved!.category).toBe('audio');
    fs.rmSync(saved!.path, { force: true });
  });

  it('a .3gp clip is saved as video', async () => {
    const saved = await saveUpload('agent-phone', 'clip.3gp', '', Buffer.from('3gp-bytes'));
    expect(saved!.category).toBe('video');
    fs.rmSync(saved!.path, { force: true });
  });
});

describe('the same phone files texted over iMessage', () => {
  it('a .caf row with no type arrives as audio typed audio/mpeg', async () => {
    const { uploadedFiles } = await fetchImessageAttachments(chatDb, 1, 'agent-phone');
    expect(uploadedFiles).toHaveLength(1);
    expect(uploadedFiles[0]).toMatchObject({ category: 'audio', mimeType: 'audio/mpeg', filename: 'memo.caf' });
    fs.rmSync(uploadedFiles[0].path, { force: true });
  });

  it('a .3gp row with no type arrives as video typed video/mp4', async () => {
    const { uploadedFiles } = await fetchImessageAttachments(chatDb, 2, 'agent-phone');
    expect(uploadedFiles).toHaveLength(1);
    expect(uploadedFiles[0]).toMatchObject({ category: 'video', mimeType: 'video/mp4', filename: 'clip.3gp' });
    fs.rmSync(uploadedFiles[0].path, { force: true });
  });
});
