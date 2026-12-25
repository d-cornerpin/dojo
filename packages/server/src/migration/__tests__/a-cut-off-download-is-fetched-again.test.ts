// A download that fails partway leaves nothing under the file's own name, so running setup again fetches it.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { runInstaller, techniques } from './an-installer-run.js';

vi.mock('../../db/connection.js', () => ({
  getDb: () => ({ prepare: () => ({ all: () => techniques, get: () => undefined }) }),
}));

const manifest = { models_or_assets: [{ url: 'https://example.com/model.bin', destination: 'models/model.bin' }] };
const saved = (): boolean => existsSync(path.join(techniques[0].directory_path, 'models', 'model.bin'));

describe('a download the installer makes', () => {
  it('has the file name only when it arrived whole, in a folder the step makes', () => {
    expect(runInstaller([{ name: 'vision', manifest }], 'curl').status).toBe(1);
    expect(saved()).toBe(false);
    expect(runInstaller([{ name: 'vision', manifest }]).status).toBe(0);
    expect(saved()).toBe(true);
  });

  it('is fetched again when the file there does not match the declared sha256', () => {
    const sha256 = createHash('sha256').update('half\n').digest('hex').toUpperCase();
    const declared = { models_or_assets: [{ ...manifest.models_or_assets[0], sha256 }] };
    const file = (): string => path.join(techniques[0].directory_path, 'models', 'model.bin');
    const oldHalf = (): void => { mkdirSync(path.dirname(file()), { recursive: true }); writeFileSync(file(), 'ha'); };
    expect(runInstaller([{ name: 'vision', manifest: declared }], '', oldHalf).status).toBe(0);
    expect(readFileSync(file(), 'utf-8')).toBe('half\n');
  });
});
