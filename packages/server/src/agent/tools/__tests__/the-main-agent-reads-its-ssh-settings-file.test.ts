// The main agent reads ~/.ssh/config, the files under ~/.ssh/config.d, known_hosts2 and allowed_signers with its
// file tool and its shell, unblanked; every other agent and every share stay refused, and a private key stays
// hidden. A scratch home; every path is absolute.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const SETTINGS = 'Host build.example.com\n  HostName build.example.com\n  User deploy-someone\n';
const { scratchDojo, MAIN, HELPER } = await import('./scratch-dojo.js');
const { home, run, text, blocked } = await scratchDojo('ssh-settings', {
  '.ssh/config': SETTINGS,
  '.ssh/id_ed25519': 'FAKE PRIVATE KEY BYTES',
  '.ssh/config.d/work': 'Host work.example.com\n  HostName work.example.com\n',
  '.ssh/known_hosts2': 'hosts2.example.com ssh-ed25519 AAAAKNOWNHOSTSTWO\n',
  '.ssh/allowed_signers': 'signer@example.com ssh-ed25519 AAAAALLOWEDSIGNER\n',
  '.ssh/deploy_key': 'FAKE CUSTOM KEY BYTES',
  'stranger.conf': 'Host other.example.com\n',
});
const config = path.join(home, '.ssh', 'config');
const others: ReadonlyArray<[string, string]> = [
  ['.ssh/config.d/work', 'HostName work.example.com'],
  ['.ssh/known_hosts2', 'AAAAKNOWNHOSTSTWO'],
  ['.ssh/allowed_signers', 'AAAAALLOWEDSIGNER'],
];
const deployKey = path.join(home, '.ssh', 'deploy_key');

describe('the main agent reads its ssh settings files', () => {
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
  it.each(others)('the main agent\'s file_read returns %s', async (file, body) => {
    expect(await text(MAIN, 'file_read', { path: path.join(home, file) })).toContain(body);
  });
  it.each(others)('the main agent\'s shell prints %s unblanked', async (file, body) => {
    const out = await run(MAIN, 'shell', { script: `cat "${path.join(home, file)}"` });
    expect(blocked(out)).toBe(false);
    expect(JSON.stringify(out)).toContain(body);
  });
  it.each(others)('a helper allowed every file is refused %s', async (file, body) => {
    const out = await run(HELPER, 'file_read', { path: path.join(home, file) });
    expect(blocked(out)).toBe(true);
    expect(JSON.stringify(out)).not.toContain(body);
  });
  it('the main agent cannot publish one of them', async () => {
    expect(await text(MAIN, 'share_publicly', { source_path: path.join(home, others[1][0]) })).toContain('sensitive-files block list');
  });
  it('a custom-named private key stays refused and blanked to the main agent', async () => {
    expect(blocked(await run(MAIN, 'file_read', { path: deployKey }))).toBe(true);
    expect(JSON.stringify(await run(MAIN, 'shell', { script: `cat "${deployKey}"` }))).not.toContain('FAKE CUSTOM KEY BYTES');
  });
});
