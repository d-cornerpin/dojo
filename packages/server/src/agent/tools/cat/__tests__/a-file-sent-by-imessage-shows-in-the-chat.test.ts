// A file the agent sends by iMessage shows in the dashboard chat on the row that made the send,
// and a file that did not go does not. Entry points: the imessage_send verb, then the chat route.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-imessage-file-in-chat', 'dojo.db'),
  };
});

// The transport is the one fake: the photo goes out, the PDF does not.
vi.mock('../../../../services/imessage-bridge.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../../services/imessage-bridge.js')>();
  return {
    ...real,
    getIMBridgeStatus: () => ({
      running: true, enabled: true, connected: true,
      approvedSenders: [], safeSenders: [], lastSeenRowId: 0,
    }),
    sendIMessageWithAttachments: vi.fn(async (_to: string, _text: string, files: string[]) => ({
      ok: false, sentFiles: files.filter((f) => f.endsWith('.png')), failedFiles: files.filter((f) => !f.endsWith('.png')),
      textSent: true, fileWhy: null,
    })),
  };
});

import { runMigrations } from '../../../../db/migrations.js';
import { commsHandlers } from '../comms.js';
import { reloadApprovedSenders } from '../../../../services/imessage-bridge.js';
import { insertMessageIfAbsent } from '../../../../memory/message-store.js';
import { chatRouter } from '../../../../gateway/routes/chat.js';
import { runWithToolCallId } from '../../../turn-state.js';
import { attachCallCapability, mintCallCapability } from '../../../effects/capability.js';
import { grantsForCall } from '../../../effects/scopes.js';
import { effectsFor } from '../../registry.js';

const AGENT = 'agent-1';
const CALL = 'toolu_send_1';

beforeEach(() => {
  const fresh = new Database(':memory:');
  mockDb.current = fresh;
  runMigrations();
  fresh.prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Agent', 'idle', '1970-01-01')`).run(AGENT);
  fresh.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ name: 'Owner', address: 'owner@example.com', is_primary: true }]));
  reloadApprovedSenders();
});

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imsg-files-')); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

const fileAt = (rel: string, bytes: string): string => {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, bytes);
  return p;
};

/** One imessage_send, run under the capability the gate loop mints from the tool's declared effects. */
async function send(attachments: string[], withRow = true) {
  const input = { recipient: 'owner@example.com', message: 'here it is', attachments };
  if (withRow) insertMessageIfAbsent({
    id: 'row-send', agentId: AGENT, role: 'assistant',
    content: JSON.stringify([{ type: 'tool_use', id: CALL, name: 'imessage_send', input }]),
  });
  const out = await runWithToolCallId(AGENT, CALL, async () => {
    attachCallCapability(mintCallCapability({
      agentId: AGENT, tool: 'imessage_send', callId: CALL, grants: grantsForCall(AGENT, effectsFor('imessage_send'), input),
    }));
    return commsHandlers['imessage_send']!({ agentId: AGENT, args: input, callId: CALL } as never);
  });
  expect(out.isError).toBe(false);
  const res = await chatRouter.request(`/${AGENT}/messages`);
  const body = await res.json() as { data: Array<{ id: string; attachments?: Array<{ filename: string; category: string; path: string }> }> };
  return body.data.find((m) => m.id === 'row-send')?.attachments;
}

const uploads = () => path.join(process.env.DOJO_HOME!, '.dojo', 'uploads', AGENT);

describe('a file sent by iMessage', () => {
  it('shows under the send in the chat, and a file that did not go does not', async () => {
    const files = await send([fileAt('photo.png', 'png-bytes'), fileAt('notes.pdf', 'pdf-bytes')]);
    expect(files?.map((a) => a.filename)).toEqual(['photo.png']);
    expect(files?.[0].category).toBe('image');
    // The chat's file route serves the agent's uploads folder, so the file is there.
    expect(path.dirname(files![0].path)).toBe(uploads());
    expect(fs.readFileSync(files![0].path, 'utf8')).toBe('png-bytes');
  });

  it('keeps two sent files of the same name apart', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000); // both copies made in the same millisecond
    const files = await send([fileAt('a/photo.png', 'first'), fileAt('b/photo.png', 'second')]);
    expect(files?.map((a) => fs.readFileSync(a.path, 'utf8'))).toEqual(['first', 'second']);
  });

  it('leaves no copy behind when there is no chat row to show it on', async () => {
    const listed = () => (fs.existsSync(uploads()) ? fs.readdirSync(uploads()) : []);
    const before = listed();
    expect(await send([fileAt('photo.png', 'png-bytes')], false)).toBeUndefined();
    expect(listed()).toEqual(before);
  });
});
