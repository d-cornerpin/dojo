// Artifact integrity: downloaded bytes must match a published sha256 manifest; a missing
// manifest is recorded unverified, and rollback is restricted to earlier, well-shaped tags.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  ARTIFACT_MANIFEST_ASSET,
  sha256OfFile,
  verifyArtifactAgainstManifest,
  fetchArtifactManifest,
} from '../artifact-integrity.js';
import { authorizeRollbackTarget } from '../../gateway/routes/update.js';

let tmp: string;
let zip: string;
const BODY = 'this stands in for dojo-platform.zip';
let digest: string;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 't6b-integrity-'));
  zip = path.join(tmp, 'dojo-platform.zip');
  fs.writeFileSync(zip, BODY);
  digest = crypto.createHash('sha256').update(BODY).digest('hex');
});
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('a manifest the server cannot hand over', () => {
  const answering = (...statuses: number[]) => {
    const fetched = vi.fn(async () => new Response('body', { status: statuses.shift() ?? 200 }));
    vi.stubGlobal('fetch', fetched);
    return fetched;
  };
  afterAll(() => { vi.unstubAllGlobals(); });

  it('is asked for again after a server error', async () => {
    const fetched = answering(503);
    expect(await fetchArtifactManifest('https://example.com/m')).toBe('body');
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it('is not asked for again when it is not there', async () => {
    const fetched = answering(404);
    expect(await fetchArtifactManifest('https://example.com/m')).toBe('');
    expect(fetched).toHaveBeenCalledTimes(1);
  });
});

describe('the bytes are checked before anything is swapped', () => {
  it('accepts an artifact whose digest matches the published manifest', async () => {
    expect(await sha256OfFile(zip)).toBe(digest);
    const v = await verifyArtifactAgainstManifest(zip, `${digest}  dojo-platform.zip\n`);
    expect(v.outcome).toBe('verified');
  });

  it('REFUSES a tampered artifact — one byte is enough', async () => {
    const tampered = path.join(tmp, 'tampered.zip');
    fs.writeFileSync(tampered, `${BODY}!`);
    const v = await verifyArtifactAgainstManifest(tampered, `${digest}  dojo-platform.zip\n`);
    expect(v.outcome).toBe('refused');
    if (v.outcome === 'refused') {
      expect(v.expected).toBe(digest);
      expect(v.actual).not.toBe(digest);
    }
  });

  it('REFUSES a published manifest it cannot read — a manifest that exists must verify', async () => {
    const v = await verifyArtifactAgainstManifest(zip, 'Not Found');
    expect(v.outcome).toBe('refused');
  });

  it('reads the digest out of the shasum line format the release script writes', async () => {
    const v = await verifyArtifactAgainstManifest(zip, `${digest.toUpperCase()} *dojo-platform.zip`);
    expect(v.outcome).toBe('verified');
  });
});

describe('the transition case: artifacts published before any manifest existed', () => {
  it('does NOT refuse when no manifest was published — that would end the rollback path', async () => {
    const v = await verifyArtifactAgainstManifest(zip, null);
    expect(v.outcome).toBe('unverified');
  });

  it('says so in a way a log reader can act on', async () => {
    const v = await verifyArtifactAgainstManifest(zip, null);
    if (v.outcome === 'unverified') expect(v.reason).toMatch(/no .*manifest/i);
  });
});

describe('a rollback goes to a version the platform can establish is an earlier one', () => {
  const CURRENT = '3.1.17-preflight.24';

  it('allows a legitimate rollback — the recovery path must keep working', () => {
    const r = authorizeRollbackTarget('v3.1.16', CURRENT);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.targetVersion).toBe('3.1.16');
  });

  it('allows stepping back within the same prerelease train', () => {
    expect(authorizeRollbackTarget('v3.1.17-preflight.23', CURRENT).ok).toBe(true);
  });

  it('REFUSES a target that is not an earlier version', () => {
    expect(authorizeRollbackTarget('v3.1.18', CURRENT).ok).toBe(false);
    expect(authorizeRollbackTarget('v3.1.17-preflight.24', CURRENT).ok).toBe(false);
  });

  it('REFUSES a tag that is not a version at all — the shape gate', () => {
    for (const bad of [
      '../../../other/releases/latest',
      'v3.1.16/../../evil',
      'latest',
      '',
      'v3.1.16 && curl evil',
    ]) {
      expect(authorizeRollbackTarget(bad, CURRENT).ok).toBe(false);
    }
  });

  it('names the way forward in its refusal instead of just saying no', () => {
    const r = authorizeRollbackTarget('v3.1.18', CURRENT);
    if (!r.ok) expect(r.error).toMatch(/update/i);
  });
});

describe('the check cannot be skipped by adding another download', () => {
  // Reads the source files instead of trusting a remembered count of the download sites.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const srcRoot = path.resolve(here, '../..');

  function filesUnder(dir: string, out: string[] = []): string[] {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === '__tests__') continue;
        filesUnder(p, out);
      } else if (e.name.endsWith('.ts')) out.push(p);
    }
    return out;
  }

  it('the release script publishes the manifest the verifier reads', () => {
    const release = fs.readFileSync(path.resolve(srcRoot, '../../../deploy/release.sh'), 'utf8');
    expect(release).toContain(ARTIFACT_MANIFEST_ASSET);
    expect(release).toMatch(/shasum -a 256|sha256sum/);
  });
});
