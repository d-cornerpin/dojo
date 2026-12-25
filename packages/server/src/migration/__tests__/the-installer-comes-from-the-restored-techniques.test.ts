// The installer is written on this Mac from the techniques it has: a script an export carried along never runs.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../home.js';

const lines = vi.hoisted(() => ({ said: [] as string[], finished: () => {} }));
vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ all: () => [], get: () => undefined }) }) }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: (m: { data: { line?: string; done?: boolean } }) => {
  if (m.data.line) lines.said.push(m.data.line);
  if (m.data.done) lines.finished();
} }));
vi.mock('../checks.js', () => ({ getLastManifest: () => null }));

import { migrationRouter } from '../../gateway/routes/migration.js';

describe('the installer after an import', () => {
  it('leaves an old setup-dependencies.sh alone', async () => {
    // The installer is a shell: it gets the throwaway home, never the real one.
    vi.stubEnv('HOME', homeDir());
    const old = path.join(homeDir(), '.dojo', 'setup-dependencies.sh');
    fs.mkdirSync(path.dirname(old), { recursive: true });
    fs.writeFileSync(old, 'echo "installing something long removed"\n');
    const done = new Promise<void>((resolve) => { lines.finished = resolve; });

    await migrationRouter.request('/run-dependency-setup', { method: 'POST' });
    await done;
    vi.unstubAllEnvs();

    expect(lines.said.join('\n')).toContain('All setup steps completed.');
    expect(lines.said.join('\n')).not.toContain('long removed');
  });
});
