// The agent's own send leaves its words on its own row, so the engine can tell at the end of the turn which words that
// person already has. A send whose helper failed keeps no payload: other code reads a failed row with a payload as a
// queued reply that failed. Real imessage_send (a stand-in `imsg`, and a stand-in for the plain Messages script),
// the outbound scope and the deliveries ledger.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

import '../../tools/cat/comms.js';
import { homeDir } from '../../../home.js';
import { toolResultOf } from '../../tool-outcome.js';
import { testDb } from './helpers/reply-sender.js';
import { imsgToolWorld, requestByIMessage, imessageSend } from './helpers/imsg-tool-send.js';

const MESSAGE = 'The tickets are booked for Friday.';
const FAILING = 'This text never-goes anywhere.';

// The stand-in fails a text naming it, so the whole send fails and the row is written failed.
imsgToolWorld('case "$*" in *never-goes*) exit 1;; esac\nexit 0');
beforeAll(() => {
  // The plain Messages script gets a stand-in too: a text send imsg failed falls back to it, and it must not reach
  // the real Messages.app. `.dojo/bin` is first on PATH here, where the engine looks for imsg.
  fs.writeFileSync(path.join(homeDir(), '.dojo', 'bin', 'osascript'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
});

const sendRows = () => testDb().prepare(
  "SELECT outcome, payload_json FROM deliveries WHERE tool = 'imessage_send'",
).all() as Array<{ outcome: string; payload_json: string | null }>;

describe('a send tool delivery row holds its words', () => {
  it('a send that goes leaves one delivered row whose payload text is the message', async () => {
    requestByIMessage();
    expect(toolResultOf(await imessageSend({ message: MESSAGE })).isError).toBeFalsy();
    const rows = sendRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].outcome).toBe('delivered');
    expect(JSON.parse(rows[0].payload_json ?? '{}').text).toBe(MESSAGE);
  });

  it('a send whose stand-in program fails leaves no payload on its row', async () => {
    requestByIMessage();
    await imessageSend({ message: FAILING });
    const rows = sendRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].outcome).toBe('failed');
    expect(rows[0].payload_json).toBeNull();
  });
});
