// When the start-up dependency check reports INSTALLED:imsg, the next file send uses that imsg in the same run.
// The check's script run is a stand-in that only prints its marker; the imsg is a stand-in in the test home.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  // Only the dependency check's own `execFile` is replaced: it reports a fresh install and runs nothing.
  const execFile = Object.assign(vi.fn(), { [promisify.custom]: async () => ({ stdout: 'INSTALLED:imsg\n', stderr: '' }) });
  return { ...real, default: { ...real, execFile }, execFile };
});

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { getImsgPath } from '../imessage-run.js';
import { ensureSystemDeps } from '../ensure-system-deps.js';
import { sendIMessageWithAttachment } from '../imessage-bridge.js';
import { plantImsg } from './imsg-stand-in.js';

const OWNER = '+15550100198';

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
});

describe('a repaired imsg', () => {
  it('is used for the next send once the dependency check says it was installed', async () => {
    expect(getImsgPath(), 'no imsg that can send at boot').toBeNull();
    // The repair lands: an imsg that can send, with its bundle, where the engine looks.
    const log = path.join(homeDir(), 'sent');
    plantImsg(`echo "$*" >> "${log}"`);
    expect(getImsgPath(), 'still the answer remembered at boot').toBeNull();

    await ensureSystemDeps();
    const file = path.join(homeDir(), 'pic.png');
    fs.writeFileSync(file, 'x');
    expect(await sendIMessageWithAttachment(OWNER, file)).toBe(true);
    expect(fs.readFileSync(log, 'utf8')).toContain(`--file ${file}`);
  });
});
