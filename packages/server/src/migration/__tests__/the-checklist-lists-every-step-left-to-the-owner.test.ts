// A step nothing checked stays on the technique's card, and a key is only said to have moved.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { boxAfterAnImport, CONTENTS } from './a-box-after-an-import.js';

const db = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => db.current }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../config/loader.js', () => ({ getProviderCredential: () => 'a-key' }));

import { runPostMigrationChecks } from '../checks.js';

describe('the post-import checklist', () => {
  it('lists an unrecognised step and a vault step, and does not call a key verified', async () => {
    const box = boxAfterAnImport() as Database.Database;
    db.current = box;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'technique-'));
    const steps = ['Pair the Bluetooth speaker', 'Add the token to the vault'];
    fs.writeFileSync(path.join(dir, 'dependencies.json'), JSON.stringify({ manual_steps: steps }));
    box.prepare('INSERT INTO techniques VALUES (?, ?)').run('Speaker', dir);
    box.prepare("INSERT INTO providers VALUES ('p', 'Cloud', 'openai', 'api_key')").run();

    const checks = await runPostMigrationChecks({ contents: { ...CONTENTS, providers: ['Cloud'] } as never });

    const card = checks.find((c) => c.id === 'technique-deps-speaker');
    expect(card).toMatchObject({ status: 'action_needed', detailItems: steps.map((text) => ({ text })) });
    expect(checks.find((c) => c.id === 'provider-Cloud')?.label).toBe('Cloud API key moved with your data');
  });
});
