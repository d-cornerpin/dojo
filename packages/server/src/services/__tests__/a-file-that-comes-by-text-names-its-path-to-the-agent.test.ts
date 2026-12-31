// A file sent by iMessage or SMS is stored, and the agent's message names the path (and the id) its tools take,
// under the stored name and after the sender's fence; the chat still shows only the person's own words.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import * as w from './mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../twilio/auth.js', () => ({ isSmsEnabled: () => true, getTwilioCreds: () => ({ sid: 'AC-example', token: 'example' }) }));
vi.mock('../imessage-run.js', async (orig) => ({ ...(await orig<typeof import('../imessage-run.js')>()), getImsgPath: () => null }));

import { stripAttachmentTags, stripInboundChannelMarker, unfenceExternal } from '@dojo/shared';
import '../../db/migrations.js';
import type { UploadedFile } from '../../gateway/upload-store.js';
import { fetchImessageAttachments } from '../imessage-attachments.js';
import { processInboundIMessage } from '../imessage-inbound.js';
import { ingestInboundSms } from '../../twilio/sms-inbound.js';

const OWNER = '+14045550100';
const CONTACT = '+19095550100';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const FILES = [
  ['a photo', 'my photo.png', 'image/png', 'image', '.png'],
  ['a voice note', 'my note.amr', 'audio/amr', 'audio', '.amr'],
  ['a Word file', 'my plan.docx', DOCX, 'office', '.docx'],
  ['a PDF', 'my bill.pdf', 'application/pdf', 'pdf', '.pdf'],
] as const;
const DOORS = [['iMessage', OWNER], ['iMessage', CONTACT], ['SMS', OWNER], ['SMS', CONTACT]] as const;
const WORDS = 'Please look at this';

let scratch: string;
beforeEach(async () => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'texted-file-'));
  await w.freshWorld();
  const insert = (key: string, value: unknown) =>
    w.world.db!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
  insert('imessage_approved_senders', [{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' }, { address: CONTACT, name: 'Friend', sharing_level: 'dont_overshare' }]);
  insert('twilio_sms_approved_senders', [{ address: CONTACT, name: 'Friend' }]);
});
afterEach(() => { vi.unstubAllGlobals(); fs.rmSync(scratch, { recursive: true, force: true }); });

async function byIMessage(from: string, name: string, mime: string): Promise<void> {
  fs.writeFileSync(path.join(scratch, name), 'bytes');
  const chatDb = new Database(':memory:');
  chatDb.exec(`CREATE TABLE attachment(ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT, transfer_name TEXT);
    CREATE TABLE message_attachment_join(message_id INTEGER, attachment_id INTEGER);
    INSERT INTO message_attachment_join VALUES (1, 1);`);
  chatDb.prepare('INSERT INTO attachment VALUES (1, ?, ?, ?)').run(path.join(scratch, name), mime, name);
  const attachmentResult = await fetchImessageAttachments(chatDb, 1, 'primary');
  chatDb.close();
  await processInboundIMessage({ sender: from, cleanedText: WORDS, attachmentResult, advanceRowId: null, wakeAgent: false, externalMessageId: 'TEXT-1' });
}

async function bySms(from: string, mime: string): Promise<void> {
  vi.stubGlobal('fetch', async () => new Response('bytes', { headers: { 'content-type': mime } }));
  await ingestInboundSms({ messageSid: 'TEXT-1', fromNumber: from, toNumber: '+18085550100', body: WORDS, numMedia: 1, mediaUrls: ['https://example.com/media/1'], mediaContentTypes: [mime] });
}

describe.each(DOORS)('by %s from %s', (door, from) => {
  it.each(FILES)('%s', async (_what, name, mime, category, ext) => {
    await (door === 'SMS' ? bySms(from, mime) : byIMessage(from, name, mime));
    const row = w.rows('SELECT content, attachments FROM messages WHERE external_message_id = ?', 'TEXT-1')[0] as { content: string; attachments: string };
    const [file] = JSON.parse(row.attachments) as UploadedFile[];
    expect(file).toMatchObject({ category });
    expect(path.extname(file.path)).toBe(ext);   // the office tools take a file by its ending
    expect(fs.existsSync(file.path)).toBe(true);
    fs.rmSync(file.path);

    const pointers = row.content.slice(row.content.search(/\n+\[[A-Za-z ]+ attached: /));
    expect(pointers).toContain(`Path: ${file.path}\n`);
    expect(pointers).toContain(`fileId: ${file.fileId}`);
    expect(pointers).not.toContain(name);   // the sender's own file name never stands outside the fence
    expect(pointers).not.toContain('EXTERNAL');

    const shown = stripAttachmentTags(stripInboundChannelMarker(unfenceExternal(row.content)));
    expect(shown.startsWith(WORDS)).toBe(true);
    expect(shown).not.toContain('attached');
  });
});
