// ════════════════════════════════════════════════════════════════════════════
// THE EXPORT MANIFEST TELLS THE TRUTH ABOUT WHICH BUILD MADE IT.
// SWEEP CORE-2 item 6, rider (ii): `config.platform_version` had three readers
// and NO writer.
//
// ── THE MEASUREMENT, BEFORE THE FIX ─────────────────────────────────────────
// `grep -rn platform_version --include='*.ts' --include='*.tsx'` at `9d982a8`,
// excluding dist, returns three non-comment sites and they are not three
// readers:
//
//   packages/server/src/migration/manifest.ts:72   the ONE actual DB read
//   packages/server/src/migration/manifest.ts:15   the field on ExportManifest
//   packages/dashboard/src/components/PostMigrationBanner.tsx:13  the dashboard mirror
//
// Nothing in the tree has EVER written `config.platform_version` — that is the
// residue `release/release-steps.ts` recorded and refused to disturb. So
// `getPlatformVersion()` fell through to its `'1.0.0'` default on every box, and
// EVERY export manifest ever produced claims it was made by platform 1.0.0. The
// import side reads the field back and does nothing with it, so the lie has cost
// nothing yet — it would cost exactly when somebody is diagnosing a bad import
// and asks which build produced the file.
//
// ── THE DISPOSITION, DECIDED BY WHAT THE READER NEEDS ───────────────────────
// The reader needs "the version of the platform that produced this export".
// The tree already has ONE authority for that — `getCurrentVersion()`, read off
// the installed platform's package.json and used by the update path, the boot
// sentinel and `release-steps.ts`. So: RETIRE THE READER, do not wire a writer.
// Wiring one would mint a SECOND version authority that can disagree with the
// first, and add a write to the boot spine for a value already derivable. The
// config key is left unwritten, and nothing reads it.
// ════════════════════════════════════════════════════════════════════════════

import { describe, it, expect } from 'vitest';
import { runMigrations } from '../../db/migrations.js';
import { generateManifest } from '../manifest.js';
import { getCurrentVersion } from '../../gateway/routes/update.js';

describe('export manifest platform_version (rider ii)', () => {
  it('the manifest\'s version comes from the tree\'s ONE version authority', async () => {
    // `generateManifest` reads the `agents` table. Until the suite got its own home
    // (T74b) this case was silently reading the DEVELOPER'S live database, where that
    // table happens to exist — so it passed by accident on one machine and would have
    // failed on a fresh checkout. The schema it needs is now made, not borrowed.
    runMigrations();
    const m = await generateManifest(1234, [], [], 0);
    expect(m.platform_version).toBe(getCurrentVersion());
    // And it is not the old lie.
    expect(m.platform_version).not.toBe('1.0.0');
    expect(m.platform_version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
