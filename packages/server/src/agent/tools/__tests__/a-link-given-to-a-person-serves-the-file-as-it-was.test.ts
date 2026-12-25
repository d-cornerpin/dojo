// share_file's link serves the file as it was when the link was made: what is written into the file afterwards never
// reaches whoever holds the link.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const MAIN = 'agent-main';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'link-frozen-'));
vi.stubEnv('DOJO_HOME', home);

const connection = await import('../../../db/connection.js');
const migrations = await import('../../../db/migrations.js');
const platform = await import('../../../config/platform.js');
const { executeTool, toolResultOf } = await import('../index.js');
const { uploadRouter } = await import('../../../gateway/routes/upload.js');
const { filesRouter } = await import('../../../gateway/routes/files.js');

const file = path.join(home, 'reports', 'report.txt');

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  db.prepare("INSERT INTO agents (id, name, status, config, classification, permissions) VALUES (?, 'main', 'idle', '{}', 'sensei', NULL)").run(MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  platform.clearPlatformConfigCache();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'the report');
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('a link given to a person serves the file as it was', () => {
  it('a later note in the file is not downloaded, and the Files page lists the file once', async () => {
    const r = toolResultOf(await executeTool(MAIN, { id: 'call-share', name: 'share_file', arguments: { path: file } }));
    const id = /\/download\/([^\s?]+)/.exec(r.content)![1];
    fs.writeFileSync(file, 'the report, with a private note');

    const served = await uploadRouter.request(`/download/${id}`);
    expect(await served.text()).toBe('the report');
    expect(served.headers.get('content-disposition')).toContain('report.txt');
    const listed = await (await filesRouter.request(`/${MAIN}`)).json() as { data: { files: Array<{ path: string }> } };
    expect(listed.data.files.map((f) => f.path)).toEqual([file]);
  });
});
