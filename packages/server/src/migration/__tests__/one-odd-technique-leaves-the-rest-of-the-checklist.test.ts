// A technique whose dependency file cannot be worked through gets its own card; the rest is still listed.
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
  it('names the odd technique and goes on with the others', async () => {
    const box = boxAfterAnImport() as Database.Database;
    db.current = box;
    for (const [name, steps] of [['Odd', [5]], ['Speaker', ['Pair the speaker']]] as const) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'technique-'));
      fs.writeFileSync(path.join(dir, 'dependencies.json'), JSON.stringify({ manual_steps: steps }));
      box.prepare('INSERT INTO techniques VALUES (?, ?)').run(name, dir);
    }
    box.prepare("INSERT INTO providers VALUES ('p', 'Cloud', 'openai', 'api_key')").run();

    const checks = await runPostMigrationChecks({ contents: { ...CONTENTS, providers: ['Cloud'] } as never });

    expect(checks.find((c) => c.id === 'technique-deps-odd')).toMatchObject({
      status: 'action_needed',
      detailItems: [{ text: 'Its list of dependencies could not be read. Check what this technique needs.' }],
    });
    expect(checks.find((c) => c.id === 'technique-deps-speaker')).toBeDefined();
    expect(checks.find((c) => c.id === 'provider-Cloud')).toBeDefined();
  });
});
