#!/usr/bin/env node
// The gate manifest: the one list of release checks that run as a plain node script.
// `npm run gates` runs it through run-gates.mjs; deploy/release.sh reads it with `--emit`.
//
//   tier   blocking  a failure refuses the build and the release.
//          report    runs and prints into the release record; never refuses.
//   phase  pre-build   reads source; runs in release.sh's opening block.
//          post-smoke  asks the packaged build release.sh has just smoke-booted.
//   releaseArgs  shell source release.sh appends to the call.
//
// release.sh also runs steps that are its own shell and so are not listed here:
// typecheck, embedded version, smoke boot, cache-prefix determinism, the unit
// suites and the checker tests in deploy/checks/__tests__.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const GATES = [
  {
    id: 'byte-hygiene',
    tier: 'blocking',
    phase: 'pre-build',
    script: 'deploy/checks/check-bytes.mjs',
    title: 'Byte-hygiene gate (no bytes that blind grep or deceive review)',
    fail: 'Byte-hygiene gate: tracked source carries NUL/control/bidi/zero-width bytes. NOT publishing.',
    why: 'NUL and C0 control bytes make a file BINARY to plain grep, which then reports no match and looks clean. Bidi/zero-width characters are the render-time version of the same trick. Early in the chain on purpose: every gate after it greps something.',
  },
  {
    id: 'no-personal-names',
    tier: 'blocking',
    phase: 'pre-build',
    script: 'deploy/checks/check-no-personal-names.mjs',
    releaseArgs: ['--release', '"$NOTES_FILE"'],
    title: 'Names/PII gate (nothing personal in what ships, in the unpublished commits or in the notes)',
    fail: 'Names/PII gate: a shipped file, a commit not yet published or the release notes carry something personal. NOT publishing.',
    why: 'A name or a personal address in a shipped file reaches every user\'s disk (comments ship: `tsconfig.base.json` sets no `removeComments`), and the repository, its commit messages and its release notes are public for ever. The check holds no list of names: it matches SHAPES (a home folder, an email address, a phone number, a key, a GitHub handle, logic keyed on a name), this checkout\'s own git identity and the values of the owner\'s never-publish file, which lies outside the repository. Each shape has fixture rows proving what it catches and what it ignores, and it refuses if its own table fails. The hooks run the same check at commit and at push. Pre-build: it reads text only.',
  },
  {
    id: 'migration-freeze',
    tier: 'blocking',
    phase: 'pre-build',
    script: 'deploy/checks/check-migration-freeze.mjs',
    title: 'Migration freeze (a migration a release shipped never changes, and a new one sorts after them)',
    fail: 'Migration freeze: a migration a release shipped changed. A box that applied it keeps the old bytes and warns at every boot. NOT publishing.',
    why: 'Migrations are raw-copied into the package and `_migrations.checksum` records the bytes a box applied, so an edit to a migration a release shipped never reaches a box that applied it: the change belongs in a new numbered file. The gate compares each version a release tag holds against the tree with the runner\'s own checksum; a file in no release tag may still change.',
  },
  {
    id: 'orphan-structures',
    tier: 'report',
    phase: 'pre-build',
    script: 'deploy/checks/check-orphans.mjs',
    title: 'Orphan-structure report (no undeclared work-shaped table; every spine structure read, waived or owed)',
    fail: 'Orphan-structure gate: an undeclared work-shaped table, a manifest entry that stopped describing the schema, or a spine structure with no production reader and no dated disposition. Reported only.',
    why: 'Two rules, one checker: every declared spine structure needs a production reader, and any table carrying an agent link and a state column must be declared in spine-manifest.json. Reads SOURCE and the migration chain, never the live ~/.dojo database. Reports only: it never refuses a release.',
  },
  {
    id: 'module-wiring',
    tier: 'report',
    phase: 'pre-build',
    script: 'deploy/checks/check-wiring.mjs',
    title: 'Module wiring report (no unreached production file without a dated allowlist line)',
    fail: 'Wiring walk: a production file no entry point reaches with no allowlist entry, a stale allowlist entry, a missing entry point, or an unresolved relative import. Reported only.',
    why: 'The orphan gate works a column at a time and cannot see a WHOLE MODULE that no longer hangs off any entry point. This walk does: it starts at the real entry points and reports the production files it never reaches, stale allowlist entries, missing entry points and unresolved relative imports. It never asks anyone to delete anything: the fix is to wire the file or write down why it survives. Reports only: it never refuses a release.',
  },
  {
    id: 'watchdog-contract',
    tier: 'report',
    phase: 'pre-build',
    script: 'deploy/checks/check-watchdog-contract.mjs',
    title: 'Watchdog/platform contract report (hand-synced copies must not drift)',
    fail: 'Watchdog contract gate: the hand-synced update-state copies disagree, a new undeclared copy appeared, or watchdog/src imported platform code. Reported only.',
    why: 'The watchdog must keep working while the platform will not boot, so it cannot import platform code, and the update-state contract (boot-attempt limit, wall clock, rollback cap, phase names, marker shape) is HAND-COPIED into both packages. If the copies drift, nothing else notices until a self-update fails on a user\'s box. Reports only: it never refuses a release.',
  },
  {
    id: 'sql-prepares',
    tier: 'blocking',
    phase: 'pre-build',
    script: 'deploy/checks/check-sql-prepares.mjs',
    title: 'SQL-prepares gate (every statement in the tree prepares against the migrated schema)',
    fail: 'SQL-prepares gate: a statement does not prepare against the schema the migration chain produces. NOT publishing.',
    why: 'A statement that no longer matches the schema throws at run time, often inside a catch that hides it. This builds the schema from the migration chain and prepares every statement in the tree, watchdog/src included. The live ~/.dojo database is never consulted.',
  },
  {
    id: 'commit-identity',
    tier: 'blocking',
    phase: 'pre-build',
    script: 'deploy/checks/check-commit-identity.mjs',
    title: 'Commit-identity gate (no machine-default author or committer since the last release)',
    fail: 'Commit-identity gate: a commit since the last release tag carries a machine-default or non-neutral identity (or this repo\'s configured identity is not a noreply address). NOT publishing.',
    why: 'A commit made on a box with no identity configured takes the machine default, a real name and user@Hostname.local, and a release publishes that history for ever. This lists every commit PREV_TAG..HEAD whose author or committer email is on a .local host or differs from the repo\'s configured noreply identity, and refuses a repo whose own configured identity is not neutral (the release commit would carry it).',
  },
  {
    id: 'upgrade-bypass',
    tier: 'blocking',
    phase: 'post-smoke',
    script: 'deploy/checks/check-upgrade-bypass.mjs',
    releaseArgs: ['"$SMOKE_PORT"', '--require-live'],
    title: 'Upgrade-header auth-bypass gate (asked of the packaged artifact, live)',
    fail: 'Upgrade-header auth-bypass gate: the packaged build let an untokened request through, or no server answered. NOT publishing.',
    why: 'Blocking in BOTH consumers, but it cannot run in the opening block: it asks the PACKAGED ARTIFACT just smoke-booted, not the working tree, because the compiled thing being shipped is what a user runs. `--require-live` turns the offline SKIP (correct for `npm run gates`) into a failure, because a release that could not ask the question must not answer it. release.sh therefore invokes it inline after the smoke boot; that is recorded here so the difference is declared rather than discovered.',
  },
  {
    id: 'shipped-souls',
    tier: 'blocking',
    phase: 'post-smoke',
    script: 'deploy/checks/check-shipped-souls.mjs',
    releaseArgs: ['"$SMOKE_PLATFORM"', '--require-artifact'],
    title: 'Shipped-souls gate (the built artifact carries templates/*-SOUL.md AND src/tools/docs/*.md where the code looks)',
    fail: 'Shipped-souls gate: the packaged build is missing a soul template or a TOOL MANUAL, or ships one the compiled assembler / doc reader cannot resolve. NOT publishing. (The gate\'s own output says which one it is: it names the file and the directory it looked in.)',
    why: 'The assembler seeds agents from `templates/*-SOUL.md` and the tool-doc generator copies `src/tools/docs/*.md`; a build that leaves either out silently serves a stub or a generated short doc. This asks the unzipped PACKAGED ARTIFACT, from the compiled code\'s own relative paths, that each file is there, byte-identical to the repo copy when the artifact is of this tree. Offline it SKIPS loudly; the release passes --require-artifact so a skip cannot stand in for an answer.',
  },
  {
    id: 'shipped-tool-docs',
    tier: 'blocking',
    phase: 'post-smoke',
    script: 'deploy/checks/check-shipped-tool-docs.mjs',
    releaseArgs: ['"$SMOKE_HOME"', '"$SMOKE_PORT"', '--require-boot'],
    title: 'Shipped tool-docs gate (the boot wrote every manual the registry owed)',
    fail: 'Shipped tool-docs gate: the packaged build booted and did not write every tool manual its own registry declares, or could not say whether it had. Agents on that build would read the PREVIOUS version\'s instructions, which look exactly like current ones. NOT publishing.',
    why: 'A boot that fails to write a tool manual leaves the previous version\'s manual in place, and a stale manual reads exactly like a current one. This asks the release\'s smoke boot twice: the runtime\'s own count from /api/health, and an independent count of the `*.md` files in the sandbox HOME, with the directory the runtime names asserted to be that sandbox. `expected` must clear a floor, because an empty registry misses nothing. Offline it SKIPS loudly; the release passes --require-boot so a skip cannot stand in for an answer.',
  },
];

// CLI: `--emit <tier> <phase>` prints one record per line for release.sh.
// Columns: id, script, releaseArgs (space-joined, may be empty), title, fail.
// The separator is US (\x1f) because bash collapses adjacent tabs, which would shift
// the columns after an empty one. Not JSON: release.sh is bash 3.2 with no jq guarantee.
// The entry guard compares real paths because import.meta.url percent-encodes spaces
// and process.argv[1] does not.
const invokedDirectly = (() => {
  if (!process.argv[1]) return false;
  try { return fileURLToPath(import.meta.url) === path.resolve(process.argv[1]); }
  catch { return false; }
})();
if (invokedDirectly) {
  const [flag, tier, phase] = process.argv.slice(2);
  if (flag !== '--emit' || !tier || !phase) {
    console.error('usage: node deploy/checks/gate-manifest.mjs --emit <blocking|report> <pre-build|post-smoke>');
    process.exit(2);
  }
  for (const g of GATES.filter((g) => g.tier === tier && g.phase === phase)) {
    process.stdout.write([g.id, g.script, (g.releaseArgs ?? []).join(' '), g.title, g.fail].join('\x1f') + '\n');
  }
}
