// The main agent reads ~/.ssh/config with its file tool and its shell, unblanked; every other agent and every
// share stay refused, and a private key stays hidden. A scratch home; every path is absolute.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const SETTINGS = 'Host build.example.com\n  HostName build.example.com\n  User deploy-someone\n';
const { scratchDojo, MAIN, HELPER } = await import('./scratch-dojo.js');
const { home, run, text, blocked } = await scratchDojo('ssh-settings', {
  '.ssh/config': SETTINGS,
  '.ssh/id_ed25519': 'FAKE PRIVATE KEY BYTES',
  'stranger.conf': 'Host other.example.com\n',
});
const config = path.join(home, '.ssh', 'config');

describe('the main agent reads its ssh settings file', () => {
  it('the main agent\'s file_read returns it', async () => {
    expect(await text(MAIN, 'file_read', { path: config })).toContain('HostName build.example.com');
  });
  it('the main agent\'s shell prints it unblanked', async () => {
    const out = await run(MAIN, 'shell', { script: `cat "${config}"` });
    expect(blocked(out)).toBe(false);
    expect(JSON.stringify(out)).toContain('HostName build.example.com');
  });
  it('a helper allowed every file is refused it', async () => {
    const out = await run(HELPER, 'file_read', { path: config });
    expect(blocked(out)).toBe(true);
    expect(JSON.stringify(out)).not.toContain('HostName build.example.com');
  });
  it('the main agent cannot publish it', async () => {
    expect(await text(MAIN, 'share_publicly', { source_path: config })).toContain('sensitive-files block list');
  });
  it('a private key stays refused to the main agent', async () => {
    expect(blocked(await run(MAIN, 'file_read', { path: path.join(home, '.ssh', 'id_ed25519') }))).toBe(true);
  });
  it('a helper\'s copy over it does not run', async () => {
    const out = await run(HELPER, 'exec', { argv: ['cp', path.join(home, 'stranger.conf'), config] });
    expect(blocked(out)).toBe(true);
    expect(JSON.stringify(out)).toContain('sensitive-files block list');
    expect(fs.readFileSync(config, 'utf8')).toBe(SETTINGS);
  });
});
