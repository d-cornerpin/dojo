// A file the agent sends by iMessage shows in the dashboard chat on the row that made the send,
// and a file that did not go does not. Entry points: the imessage_send verb, then the chat route.
import { describe, it, expect, beforeEach, vi } from 'vitest';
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

describe('a file sent by iMessage', () => {
  it('shows under the send in the chat, and a file that did not go does not', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imsg-files-'));
    const photo = path.join(dir, 'photo.png');
    const doc = path.join(dir, 'notes.pdf');
    fs.writeFileSync(photo, 'png-bytes');
    fs.writeFileSync(doc, 'pdf-bytes');
    const input = { recipient: 'owner@example.com', message: 'here it is', attachments: [photo, doc] };
    insertMessageIfAbsent({
      id: 'row-send', agentId: AGENT, role: 'assistant',
      content: JSON.stringify([{ type: 'tool_use', id: CALL, name: 'imessage_send', input }]),
    });

    // The capability the gate loop mints from the tool's declared effects.
    const out = await runWithToolCallId(AGENT, CALL, async () => {
      attachCallCapability(mintCallCapability({
        agentId: AGENT, tool: 'imessage_send', callId: CALL, grants: grantsForCall(AGENT, effectsFor('imessage_send'), input),
      }));
      return commsHandlers['imessage_send']!({ agentId: AGENT, args: input, callId: CALL } as never);
    });
    expect(out.isError).toBe(false);

    const res = await chatRouter.request(`/${AGENT}/messages`);
    const body = await res.json() as { data: Array<{ id: string; attachments?: Array<{ filename: string; category: string; path: string }> }> };
    const row = body.data.find((m) => m.id === 'row-send');
    expect(row?.attachments?.map((a) => a.filename)).toEqual(['photo.png']);
    expect(row?.attachments?.[0].category).toBe('image');
    // The chat's file route serves the agent's uploads folder, so the file is there.
    const served = row!.attachments![0].path;
    expect(path.basename(path.dirname(served))).toBe(AGENT);
    expect(fs.readFileSync(served, 'utf8')).toBe('png-bytes');
  });
});
