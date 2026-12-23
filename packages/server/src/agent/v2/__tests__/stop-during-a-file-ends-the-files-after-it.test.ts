// The owner presses Stop while the agent's own send is handing over a file: no file after it is tried, even though
// the stop flag is down again by the time that file's send ends, and each is named as not sent. imsg is a mock.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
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
import { sendIMessageWithAttachments } from '../../../services/imessage-bridge.js';
import { stopAgent } from '../../runtime.js';
import { stoppedAgents, stopFencedRuns } from '../../shared-state.js';
import { stopWaiterCount } from '../../stop-waiters.js';

const OWNER = '+12025550198';
const AGENT = 'agent-sender';
let files: string[] = [];

const filesTried = (): string[] => runMock.mock.calls.map((c) => c[1] as readonly string[])
  .filter((argv) => argv.includes('--file')).map((argv) => argv[argv.indexOf('--file') + 1]);

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
  const dir = path.join(homeDir(), '.dojo', 'uploads', AGENT);
  fs.mkdirSync(dir, { recursive: true });
  files = ['one.png', 'two.png', 'three.png'].map((name) => path.join(dir, name));
  for (const file of files) fs.writeFileSync(file, 'PNG');
});
beforeEach(() => {
  runMock.mockReset();
  runMock.mockImplementation(async () => '');
});

describe('a Stop during a file ends the files after it', () => {
  it('never tries the second and third file, and names them as not sent', async () => {
    runMock.mockImplementation(async () => {
      stopAgent(AGENT);
      // The run can end, and lower its flag, while the send still waits for the file.
      stoppedAgents.delete(AGENT);
      stopFencedRuns.delete(AGENT);
      return '';
    });
    const sent = await sendIMessageWithAttachments(OWNER, '', files, { agentId: AGENT });
    expect(filesTried()).toEqual([files[0]]);
    expect(sent).toMatchObject({ sentFiles: [files[0]], failedFiles: [files[1], files[2]] });
    expect(sent.fileWhy).toBe("not sent: the owner's Stop was already standing, so it never started");
    expect(stopWaiterCount(AGENT)).toBe(0);
  });

  it('without a Stop all three go, and no wait is left open', async () => {
    const sent = await sendIMessageWithAttachments(OWNER, '', files, { agentId: AGENT });
    expect(filesTried()).toEqual(files);
    expect(sent).toMatchObject({ ok: true, failedFiles: [] });
    expect(stopWaiterCount(AGENT)).toBe(0);
  });
});
