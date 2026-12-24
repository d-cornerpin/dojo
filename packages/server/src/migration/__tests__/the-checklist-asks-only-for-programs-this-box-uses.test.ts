// A program is asked for only when the installer installs it for this box.
import { describe, it, expect, vi } from 'vitest';
import type Database from 'better-sqlite3';

let db: Database.Database;
vi.mock('../../db/connection.js', () => ({ getDb: () => db }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../google/auth.js', () => ({ getValidAccessTokenForAccount: async () => 'token' }));

import { boxAfterAnImport, CONTENTS } from './a-box-after-an-import.js';
import { runPostMigrationChecks } from '../checks.js';

const ids = async (): Promise<string[]> => (await runPostMigrationChecks({ contents: CONTENTS as never })).map((c) => c.id);

describe('the programs on the checklist', () => {
  it('are those of the providers and the tunnel this box has', async () => {
    db = boxAfterAnImport();
    db.exec(`CREATE TABLE google_accounts (id TEXT, email TEXT, kind TEXT, position INTEGER, refresh_token TEXT, connected INTEGER);
      INSERT INTO google_accounts VALUES ('g', 'a@example.com', 'agent', 0, 'r', 1);`);
    const without = await ids();
    expect(without).toContain('google-account-g');
    for (const id of ['gws-cli', 'ollama', 'cloudflared']) expect(without).not.toContain(id);

    db.exec(`INSERT INTO providers VALUES ('o', 'Local', 'ollama', 'none'); INSERT INTO config VALUES ('tunnel_enabled', 'true');`);
    const withBoth = await ids();
    expect(withBoth).toContain('ollama');
    expect(withBoth).toContain('cloudflared');
  });

  it('a named tunnel waits for the owner to turn it off on the old Dojo, whatever is installed', async () => {
    db = boxAfterAnImport();
    db.exec("INSERT INTO config VALUES ('tunnel_enabled', 'true'), ('tunnel_mode', 'named')");
    const tunnel = (await runPostMigrationChecks({ contents: CONTENTS as never })).find((c) => c.id === 'cloudflare-tunnel');
    expect(tunnel).toMatchObject({ status: 'action_needed', category: 'action', detail: expect.stringContaining('turned OFF') });
  });
});
