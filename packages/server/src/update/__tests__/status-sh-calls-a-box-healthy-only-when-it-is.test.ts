// status.sh says Healthy only for the watchdog's own condition: ok, and no database error.
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../deploy/scripts/status.sh');
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'status-sh-'));
const bin = path.join(home, 'bin');
fs.mkdirSync(bin);
const stand = (name: string, body: string): void => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
stand('launchctl', ':');
stand('ollama', ':');
stand('curl', 'printf %s "$HEALTH_BODY"');

const apiLine = (body: string): string =>
  execFileSync('bash', [SCRIPT], { encoding: 'utf-8', env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, HEALTH_BODY: body } })
    .split('\n').find((l) => l.includes('API:')) ?? '';

afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe('the status script', () => {
  it('calls a starting server and a database error not ready', () => {
    expect(apiLine('{"ok":true,"data":{"uptime":5,"agents":2,"db":"ok"}}')).toContain('Healthy (2 agents');
    expect(apiLine('{"ok":false,"error":"Dojo is starting"}')).toContain('not ready');
    expect(apiLine('{"ok":true,"data":{"uptime":5,"agents":0,"db":"error"}}')).toContain('not ready');
    expect(apiLine('')).toContain('Not responding');
  });
});
