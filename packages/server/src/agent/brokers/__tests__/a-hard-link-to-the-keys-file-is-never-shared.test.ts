// A HARD LINK gives a file's bytes a second name, and every deny row matches names. These clauses drive the real
// entry point createPublicShare in a throw-away home: the link is refused, its bytes stay unpublished, a copy is not.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../services/tunnel.js', () => ({
  getTunnelStatus: () => ({
    enabled: false,
    mode: 'quick',
    status: 'inactive' as const,
    url: null,
    error: null,
    startedAt: null,
    cloudflaredInstalled: false,
  }),
  outsideBase: () => null,
}));

// The deny list answers against homeDir() and OUT_DIR is computed from it at import time,
// so the fake home goes in BEFORE the import, exactly as the sibling sensitive test does it.
const tmpHome = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'hard-link-share-'));
process.env.DOJO_HOME = tmpHome;

import { createPublicShare, OUT_DIR } from '../../../services/public-share.js';

const KEY_BYTES = 'keys_file_marker: redacted-in-test';
const DB_BYTES = 'database_marker: redacted-in-test';

let workDir: string;
const keysFile = path.join(tmpHome, '.dojo', 'secrets.yaml');
const dbFile = path.join(tmpHome, '.dojo', 'data', 'dojo.db');

/** Everything under the share directory, relative and sorted. */
function shareTree(slug: string, dir?: string, out: string[] = []): string[] {
  const root = path.join(OUT_DIR, slug);
  const here = dir ?? root;
  for (const entry of fs.readdirSync(here, { withFileTypes: true })) {
    const full = path.join(here, entry.name);
    if (entry.isDirectory()) shareTree(slug, full, out);
    else out.push(path.relative(root, full));
  }
  return out.sort();
}

/** The text of every published file at once, so a marker cannot hide in an unexpected one. */
function publishedText(slug: string): string {
  return shareTree(slug).map((rel) => fs.readFileSync(path.join(OUT_DIR, slug, rel), 'utf8')).join('\n');
}

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'hard-link-src-'));
  fs.mkdirSync(path.dirname(keysFile), { recursive: true });
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  fs.writeFileSync(keysFile, KEY_BYTES);
  fs.writeFileSync(dbFile, DB_BYTES);
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe('a hard link to a protected file is refused by identity, not by name', () => {
  it('refuses a hard link to the keys file shared as a single file', () => {
    const link = path.join(workDir, 'notes.txt');
    fs.linkSync(keysFile, link);

    expect(() => createPublicShare({ sourcePath: link })).toThrow(/can never be published/);
  });

  it('holds a hard link back inside a shared folder, and no published file carries the protected bytes', () => {
    fs.writeFileSync(path.join(workDir, 'index.html'), '<html><body>plain page</body></html>');
    fs.linkSync(keysFile, path.join(workDir, 'keys-copy.txt'));
    fs.linkSync(dbFile, path.join(workDir, 'snapshot.bin'));

    const result = createPublicShare({ sourcePath: workDir });

    expect(shareTree(result.slug)).toEqual(['index.html']);
    expect(publishedText(result.slug)).not.toContain('keys_file_marker');
    expect(publishedText(result.slug)).not.toContain('database_marker');
  });

  it('still shares a plain copy of the same bytes: the check is identity, not content', () => {
    const copy = path.join(workDir, 'notes.txt');
    fs.writeFileSync(copy, KEY_BYTES);

    const result = createPublicShare({ sourcePath: copy });

    expect(fs.readFileSync(path.join(OUT_DIR, result.slug, 'notes.txt'), 'utf8')).toBe(KEY_BYTES);
  });
});
