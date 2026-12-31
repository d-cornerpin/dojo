// 707 — two pictures of one text that share a file name (many senders call every picture
// `image.jpg`) must both survive: neither copy may overwrite the other.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => null,
}));

import { homeDir } from '../../home.js';
import { fetchImessageAttachments } from '../imessage-attachments.js';

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'imsg-att-'));
let chatDb: Database.Database;

beforeAll(() => {
  // The uploads land under the test home, never the real one.
  expect(homeDir().startsWith(os.tmpdir()) || homeDir().includes('test'), 'uploads go to a test home').toBe(true);
  fs.writeFileSync(path.join(SCRATCH, 'a.jpg'), 'AAA');
  fs.writeFileSync(path.join(SCRATCH, 'b.jpg'), 'BBB');
  chatDb = new Database(':memory:');
  chatDb.exec(`CREATE TABLE attachment(ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT, transfer_name TEXT);
    CREATE TABLE message_attachment_join(message_id INTEGER, attachment_id INTEGER);`);
  const ins = chatDb.prepare('INSERT INTO attachment(ROWID, filename, mime_type, transfer_name) VALUES (?, ?, ?, ?)');
  ins.run(1, path.join(SCRATCH, 'a.jpg'), 'image/jpeg', 'image.jpg');
  ins.run(2, path.join(SCRATCH, 'b.jpg'), 'image/jpeg', 'image.jpg');
  chatDb.prepare('INSERT INTO message_attachment_join VALUES (1, 1), (1, 2)').run();
  fs.writeFileSync(path.join(SCRATCH, 'bad.heic'), 'not a picture');
  ins.run(3, path.join(SCRATCH, 'bad.heic'), 'image/heic', 'photo.heic');
  chatDb.prepare('INSERT INTO message_attachment_join VALUES (2, 3)').run();
  fs.writeFileSync(path.join(SCRATCH, 'doc.pdf'), '%PDF-1.4');
  ins.run(5, path.join(SCRATCH, 'doc.pdf'), 'application/pdf', 'doc.pdf');
  chatDb.prepare('INSERT INTO message_attachment_join VALUES (4, 5)').run();
});
afterAll(() => { chatDb.close(); fs.rmSync(SCRATCH, { recursive: true, force: true }); });

describe('707 same-named attachments both survive', () => {
  it('two entries, two paths, each with its own bytes, both still named image.jpg', async () => {
    const { uploadedFiles } = await fetchImessageAttachments(chatDb, 1, 'agent-x');
    expect(uploadedFiles).toHaveLength(2);
    expect(uploadedFiles[0].path).not.toBe(uploadedFiles[1].path);
    expect(fs.readFileSync(uploadedFiles[0].path, 'utf8')).toBe('AAA');
    expect(fs.readFileSync(uploadedFiles[1].path, 'utf8')).toBe('BBB');
    expect(uploadedFiles.map((f) => f.filename)).toEqual(['image.jpg', 'image.jpg']);
    for (const f of uploadedFiles) fs.rmSync(f.path, { force: true });
  });
});

describe('707 an agent id that would leave the uploads folder', () => {
  it('stores no file and lists every attachment as mentioned', async () => {
    const { uploadedFiles, mentionedAttachments } = await fetchImessageAttachments(chatDb, 1, '../escape');
    expect(uploadedFiles).toHaveLength(0);
    expect(mentionedAttachments.map((m) => m.name)).toEqual(['image.jpg', 'image.jpg']);
    expect(fs.existsSync(path.join(homeDir(), '.dojo', 'escape'))).toBe(false);
  });
});

describe('an iPhone photo texted to the agent', () => {
  it('whose conversion fails stays an image, so the model is told it could not be processed', async () => {
    const { uploadedFiles, mentionedAttachments } = await fetchImessageAttachments(chatDb, 2, 'agent-x');
    expect(uploadedFiles).toEqual([expect.objectContaining({ filename: 'photo.heic', category: 'image' })]);
    expect(mentionedAttachments).toHaveLength(0);
    fs.rmSync(path.join(homeDir(), '.dojo', 'uploads', 'agent-x'), { recursive: true, force: true });
  });

  it.runIf(process.platform === 'darwin')('is stored as a JPEG picture', async () => {
    const png = path.join(SCRATCH, 'tiny.png');
    fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));
    execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', png, '--out', path.join(SCRATCH, 'real.heic')], { stdio: 'pipe' });
    chatDb.prepare('INSERT INTO attachment(ROWID, filename, mime_type, transfer_name) VALUES (4, ?, ?, ?)').run(path.join(SCRATCH, 'real.heic'), 'image/heic', 'photo.heic');
    chatDb.prepare('INSERT INTO message_attachment_join VALUES (3, 4)').run();
    const { uploadedFiles } = await fetchImessageAttachments(chatDb, 3, 'agent-x');
    expect(uploadedFiles).toHaveLength(1);
    expect(uploadedFiles[0]).toMatchObject({ mimeType: 'image/jpeg', category: 'image' });
    expect(uploadedFiles[0].path.endsWith('.jpg')).toBe(true);
    expect(uploadedFiles[0].filename.endsWith('.jpg')).toBe(true);
    fs.rmSync(path.join(homeDir(), '.dojo', 'uploads', 'agent-x'), { recursive: true, force: true });
  });
});

describe('a PDF texted to the agent', () => {
  it('is stored as a PDF with its own bytes and name', async () => {
    const { uploadedFiles } = await fetchImessageAttachments(chatDb, 4, 'agent-x');
    expect(uploadedFiles).toHaveLength(1);
    expect(uploadedFiles[0]).toMatchObject({ category: 'pdf', filename: 'doc.pdf' });
    expect(fs.readFileSync(uploadedFiles[0].path, 'utf8')).toBe('%PDF-1.4');
    fs.rmSync(path.join(homeDir(), '.dojo', 'uploads', 'agent-x'), { recursive: true, force: true });
  });
});
