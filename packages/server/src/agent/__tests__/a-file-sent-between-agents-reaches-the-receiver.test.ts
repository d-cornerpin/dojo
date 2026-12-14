// A file one agent sends to another is named for the receiver's model, whatever kind of file it is.
// The chat door already says so (buildContentWithAttachments); the agent-to-agent door stored the file
// on the row and said nothing, so a text file arrived and the receiver never learned of it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../db/migrations.js';
import { homeDir } from '../../home.js';
import { deliverA2AMessage } from '../a2a-transport.js';
import { freshAgentsDb, testDb, ASKER, HELPER } from './helpers/agent-requests.js';

const THREAD = 'thread-file-between-agents';

interface Stored { fileId: string; filename: string; mimeType: string; category: string; size: number; path: string }
const deliveredRow = (messageId: string) => testDb().prepare(
  'SELECT content, attachments FROM messages WHERE id = ?',
).get(messageId) as { content: string; attachments: string | null };

let srcDir = '';
beforeEach(() => {
  freshAgentsDb(runMigrations);
  srcDir = fs.mkdtempSync(path.join(homeDir(), 'a2a-file-sent-src-'));
});
afterEach(() => { fs.rmSync(srcDir, { recursive: true, force: true }); srcDir = ''; });

describe('a file sent between agents reaches the receiver', () => {
  it('the text file is named in the row the receiver reads, and read with file_read', async () => {
    const note = path.join(srcDir, 'the-note.txt');
    fs.writeFileSync(note, 'the figure is 42');

    const more = await deliverA2AMessage({
      intent: 'DELIVERABLE', threadId: THREAD, requiresResponse: false,
      payload: 'the file you asked for', toAgent: HELPER, fromAgent: ASKER, attachPaths: [note],
    });
    expect(more.delivered).toBe(true);

    const row = deliveredRow(more.messageId!);
    const [stored] = JSON.parse(row.attachments!) as Stored[];
    expect(fs.readFileSync(stored.path, 'utf8')).toBe('the figure is 42');

    // The receiver's model is told the path and how to open it, exactly as it is in chat.
    expect(row.content).toContain(`[File attached: ${stored.filename} (${stored.size} bytes)]`);
    expect(row.content).toContain(`Path: ${stored.path}`);
    expect(row.content).toContain('Use file_read with this path to read the file contents.');
    expect(stored.category).toBe('text');
    expect(stored.mimeType).toBe('text/plain');
  });

  it('an image sent between agents is marked as an image on the row', async () => {
    const picture = path.join(srcDir, 'a-picture.png');
    fs.writeFileSync(picture, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const more = await deliverA2AMessage({
      intent: 'DELIVERABLE', threadId: THREAD, requiresResponse: false,
      payload: 'the picture too', toAgent: HELPER, fromAgent: ASKER, attachPaths: [picture],
    });
    expect(more.delivered).toBe(true);

    const [stored] = JSON.parse(deliveredRow(more.messageId!).attachments!) as Stored[];
    expect(stored.category).toBe('image');
    expect(stored.mimeType).toBe('image/png');
  });
});
