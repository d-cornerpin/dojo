// The owner presses Stop while the agent's send still waits behind another one: it is dropped, words and files,
// even though the stop flag is down again by the time its turn comes. imsg is a mock.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));
vi.mock('../../../services/imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../../../services/imessage-run.js')>()),
  getImsgPath: () => '/stand-in/imsg',
  runMessagesProgram: runMock,
}));

import { runMigrations } from '../../../db/migrations.js';
import { getDb } from '../../../db/connection.js';
import { homeDir } from '../../../home.js';
import { sendIMessage, sendIMessageWithAttachments } from '../../../services/imessage-bridge.js';
import { stopAgent } from '../../runtime.js';
import { stoppedAgents, stopFencedRuns } from '../../shared-state.js';
import { stopWaiterCount } from '../../stop-waiters.js';

const OWNER = '+12025550198';
const AGENT = 'agent-sender';
const NOT_STARTED = "not sent: the owner's Stop was already standing, so it never started";
let file = '';

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
  const dir = path.join(homeDir(), '.dojo', 'uploads', AGENT);
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, 'one.png');
  fs.writeFileSync(file, 'PNG');
});

/** Holds the line with an owner notice, asks for the agent's send, presses Stop, then lets the notice go. */
async function stopWhileWaiting(words: string, files: string[]) {
  runMock.mockReset();
  let release!: () => void;
  runMock.mockImplementationOnce(() => new Promise<string>((done) => { release = () => done(''); }));
  const notice = sendIMessage(OWNER, 'an owner notice');
  const send = sendIMessageWithAttachments(OWNER, words, files, { agentId: AGENT });
  await vi.waitFor(() => expect(runMock).toHaveBeenCalledTimes(1));
  stopAgent(AGENT);
  stoppedAgents.delete(AGENT);
  stopFencedRuns.delete(AGENT);
  release();
  expect(await notice, 'the send ahead of it is not the agent\'s, so it still goes').toBe(true);
  return send;
}

describe('a Stop drops a send still waiting its turn', () => {
  it('sends neither the words nor the file, and says why', async () => {
    const sent = await stopWhileWaiting('here it is', [file]);
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(sent).toMatchObject({ ok: false, textSent: false, sentFiles: [], failedFiles: [file], textWhy: NOT_STARTED });
    expect(stopWaiterCount(AGENT)).toBe(0);
  });

  it('sends no file that had no words with it', async () => {
    const sent = await stopWhileWaiting('', [file]);
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(sent).toMatchObject({ ok: false, sentFiles: [], failedFiles: [file], textWhy: NOT_STARTED });
    expect(stopWaiterCount(AGENT)).toBe(0);
  });
});
