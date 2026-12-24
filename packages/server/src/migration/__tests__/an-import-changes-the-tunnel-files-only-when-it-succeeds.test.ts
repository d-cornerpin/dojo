// ~/.cloudflared is outside what a failed import puts back, so it is replaced only after the commit.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../db/connection.js', () => ({ closeDb: vi.fn(), getDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../checks.js', () => ({ runPostMigrationChecks: vi.fn(async () => []), setLastManifest: vi.fn() }));
vi.mock('../import-recovery.js', () => ({ restartAfterFailedImport: vi.fn(async () => null), noteBackupStuck: vi.fn(), clearImportCard: vi.fn() }));
vi.mock('../../config/platform.js', () => ({ clearPlatformConfigCache: vi.fn() }));

import { performImport } from '../import.js';
import { homeDir } from '../../home.js';
import { makeExportFile } from './an-export-file.js';

const config = path.join(homeDir(), '.cloudflared', 'config.yml');

async function exportWithTunnel(): Promise<string> {
  const staged = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-'));
  fs.mkdirSync(path.join(staged, 'cloudflared'));
  fs.writeFileSync(path.join(staged, 'cloudflared', 'config.yml'), 'credentials-file: /old/home/.cloudflared/t.json\n');
  return makeExportFile(staged, 'password-1');
}

describe('the tunnel files of this Mac', () => {
  it('stay when the import fails and are replaced, with this home, when it succeeds', async () => {
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, 'this mac\n');
    const zip = await exportWithTunnel();

    await expect(performImport(zip, 'password-1', async () => {}, async () => { throw new Error('change failed'); }))
      .rejects.toThrow('change failed');
    expect(fs.readFileSync(config, 'utf-8')).toBe('this mac\n');

    await performImport(zip, 'password-1', async () => {}, async () => {});
    expect(fs.readFileSync(config, 'utf-8')).toBe(`credentials-file: ${homeDir()}/.cloudflared/t.json\n`);
  });
});
