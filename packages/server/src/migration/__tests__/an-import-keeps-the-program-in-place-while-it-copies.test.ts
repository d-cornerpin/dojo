// A power cut during an import leaves a Dojo that starts: the program folder stays where the launch
// agents point while the new home is built beside it.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../home.js';
import { makeExportFile } from './an-export-file.js';
import { stagedExport } from './a-staged-export.js';

const program = path.join(homeDir(), '.dojo', 'platform', 'package.json');
const seen = vi.hoisted(() => ({ programThere: [] as boolean[], during: false }));
vi.mock('../fs-copy.js', async (orig) => {
  const real = await orig<typeof import('../fs-copy.js')>();
  return { ...real, copyTree: (...args: Parameters<typeof real.copyTree>) => {
    if (seen.during) seen.programThere.push(fs.existsSync(program));
    real.copyTree(...args);
  } };
});
vi.mock('../../db/connection.js', () => ({ closeDb: vi.fn(), getDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../checks.js', () => ({ runPostMigrationChecks: vi.fn(async () => []), setLastManifest: vi.fn() }));
vi.mock('../../config/platform.js', () => ({ clearPlatformConfigCache: vi.fn() }));

import { performImport } from '../import.js';

describe('an import', () => {
  it('has the program in place during every copy, and ends with it and the imported data', async () => {
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, '{}');
    const file = await makeExportFile(stagedExport({ 'notes/imported.txt': 'imported' }), 'password-for-test', homeDir());
    seen.during = true;

    await performImport(file, 'password-for-test', async () => {}, async () => {});

    expect(seen.programThere.length).toBeGreaterThan(1);
    expect(seen.programThere).not.toContain(false);
    expect(fs.existsSync(program)).toBe(true);
    expect(fs.readFileSync(path.join(homeDir(), '.dojo', 'notes', 'imported.txt'), 'utf-8')).toBe('imported');
  });
});
