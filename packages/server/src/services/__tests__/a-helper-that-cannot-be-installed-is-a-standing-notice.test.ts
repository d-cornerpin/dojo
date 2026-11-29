// When the start-up check cannot install imsg, the reason stands as an owner notice (there when he next looks, with no
// tab open at boot) and is what a file send tells the agent; a later run that finds imsg working ends it. The check's script
// run is a stand-in that only prints its markers.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const out = vi.hoisted(() => ({ stdout: '' }));
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  const execFile = Object.assign(vi.fn(), { [promisify.custom]: async () => ({ stdout: out.stdout, stderr: '' }) });
  return { ...real, default: { ...real, execFile }, execFile };
});
vi.mock('../imessage-run.js', async (orig) => ({ ...(await orig<typeof import('../imessage-run.js')>()), getImsgPath: () => null }));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { ensureSystemDeps } from '../ensure-system-deps.js';
import { sendIMessageWithAttachment } from '../imessage-bridge.js';

const OWNER = '+12025550198';
const WHY = 'the folder /usr/local/bin cannot be written by this Mac user, so imsg cannot be put there';
const told = () => getDb().prepare("SELECT value FROM healer_state WHERE scope = 'owner_told' AND key = 'dep:imsg'").get() as { value: string } | undefined;
let file = '';

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
  file = path.join(homeDir(), 'pic.png');
  fs.writeFileSync(file, 'x');
});

describe('a helper that cannot be installed', () => {
  it('stands as an owner notice naming why, and the file send says the same instead of a repair at start-up', async () => {
    out.stdout = `FAILED:imsg ${WHY}\n`;
    await ensureSystemDeps();
    expect(told()?.value).toContain(WHY);
    const why = await sendIMessageWithAttachment(OWNER, file);
    expect(why).toContain(WHY);
    expect(why).not.toContain('repairs it at start-up');
  });

  it('ends when a later check finds imsg working, even while another program still fails', async () => {
    out.stdout = 'PRESENT:imsg\nFAILED:whisper-cpp the download failed\n';
    await ensureSystemDeps();
    expect(told()).toBeUndefined();
    expect(await sendIMessageWithAttachment(OWNER, file)).toContain('repairs it at start-up');
  });
});
