// What Messages marks with an error reaches the agent as that error: a text Messages refused and a file Messages
// refused both answer their code, and the general helper sentence stays away from a known code. The send program is
// the stand-in of the text test, and it writes the row Messages writes for a refused send; the bridge reads running.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { homeDir } from '../../home.js';
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const out = vi.hoisted(() => ({ stdout: '' }));
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  const execFile = Object.assign(vi.fn(), { [promisify.custom]: async () => ({ stdout: out.stdout, stderr: '' }) });
  return { ...real, default: { ...real, execFile }, execFile };
});

// The helper is a stand-in: getImsgPath points where the test says, and every run is this one mock.
const imsg = vi.hoisted(() => ({ path: null as string | null }));
const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));
vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => imsg.path,
  runMessagesProgram: runMock,
}));

// The tool door only answers while the bridge runs; here it only needs to read as running, and every real send
// function of the bridge stays in place under the spread.
vi.mock('../imessage-bridge.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-bridge.js')>()),
  getIMBridgeStatus: () => ({ running: true, enabled: true, connected: false, approvedSenders: [], safeSenders: [], lastSeenRowId: 0 }),
}));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { mintCallCapability, attachCallCapability } from '../../agent/effects/capability.js';
import { runWithToolCallId } from '../../agent/turn-state.js';
import { commsHandlers } from '../../agent/tools/cat/comms.js';

const OWNER = '+12025550198';
const AGENT = 'agent-send-1';
const TEXT = 'the plan moved to seven';
const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
const filePath = path.join(homeDir(), '.dojo', 'uploads', AGENT, 'floorplan.png');
const appleNs = (unixMs: number): number => (unixMs - 978307200000) * 1e6;

let chat: Database.Database;

// The row fake Messages writes for this send: from me, in the owner's chat, a second past the moment the send ran,
// carrying the named file when the case sends one, marked with the is_sent and error the case asks for.
const messagesRow = (isSent: number, error: number, withFile: boolean): void => {
  const inserted = chat.prepare('INSERT INTO message (text, is_from_me, date, is_sent, error) VALUES (?, 1, ?, ?, ?)')
    .run(withFile ? null : TEXT, appleNs(Date.now() + 1000), isSent, error);
  chat.prepare('INSERT INTO chat_message_join (chat_id, message_id) VALUES (1, ?)').run(inserted.lastInsertRowid);
  if (withFile) {
    const attachment = chat.prepare('INSERT INTO attachment (filename, transfer_name) VALUES (?, ?)')
      .run(filePath, path.basename(filePath));
    chat.prepare('INSERT INTO message_attachment_join (message_id, attachment_id) VALUES (?, ?)')
      .run(inserted.lastInsertRowid, attachment.lastInsertRowid);
  }
};

// The call reaches the handler as the gate loop opens it: a live per-call capability naming the one file,
// so the attachment pre-flight may stat it.
const CALL = 'call-1';
const send = (args: Record<string, unknown>) =>
  runWithToolCallId(AGENT, CALL, async () => {
    attachCallCapability(mintCallCapability({
      agentId: AGENT, tool: 'imessage_send', callId: CALL,
      grants: [{ kind: 'fs_read', at: 'path', lexical: filePath, real: filePath }],
    }));
    return commsHandlers['imessage_send']!({ agentId: AGENT, args, callId: CALL } as never);
  });

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO agents (id, name, status, session_started_at) VALUES (?, 'Sender', 'idle', '1970-01-01')").run(AGENT);
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, 'PNG');
});
beforeEach(() => {
  runMock.mockReset();
  runMock.mockImplementation(async () => '');
  imsg.path = '/stand-in/imsg';
  fs.rmSync(chatPath, { force: true });
  chat = fakeMessagesDb(chatPath, [OWNER]);
});
afterEach(() => { chat.close(); fs.rmSync(chatPath, { force: true }); });

describe('a send Messages marks with an error tells the agent its code', () => {
  it('a text Messages refused with error 22 answers with that code, not with the general helper sentence', async () => {
    runMock.mockImplementation(async () => { messagesRow(0, 22, false); return ''; });
    const answer = await send({ recipient: OWNER, message: TEXT });
    expect(answer.isError, 'nothing went out').toBe(true);
    expect(answer.content, 'the agent reads the code Messages gave').toContain('error 22');
    expect(answer.content, 'a known code needs no guess about imsg, AppleScript or the Automation setting').not.toContain('Automation');
  });

  it('a file Messages refused with error 22 answers with that code', async () => {
    runMock.mockImplementation(async () => { messagesRow(0, 22, true); return ''; });
    const answer = await send({ recipient: OWNER, message: '', attachments: [filePath] });
    expect(answer.isError, 'the file did not go').toBe(true);
    expect(answer.content, 'the agent reads the code Messages gave').toContain('error 22');
  });

  it('control: a file whose row Messages marked sent answers as sent', async () => {
    runMock.mockImplementation(async () => { messagesRow(1, 0, true); return ''; });
    const answer = await send({ recipient: OWNER, message: '', attachments: [filePath] });
    expect(answer.isError, 'Messages marked it sent').toBe(false);
    expect(answer.content).toContain('1/1 attachment');
  });
});
