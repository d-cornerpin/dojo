#!/usr/bin/env node
// ════════════════════════════════════════
// THE MIGRATION FREEZE: a migration a release shipped never changes.
//
// Migrations are raw-copied into the package and `_migrations.checksum` records the bytes a box
// applied; a box whose file later differs warns at every boot and never re-runs it. So the bytes a
// release tag shipped may not be edited: a change goes in a NEW numbered file. A file in no release
// tag has reached no user's box and may still change. The checksum is the runner's own (sha256 of
// the text with CRLF normalised, `db/migrations.ts`).
//
// It also holds the ORDER: a file new since the last release tag sorts after every file that tag
// holds, so a fresh install and an updated box apply the steps in the same order.
//
// Usage:  node deploy/checks/check-migration-freeze.mjs
// ════════════════════════════════════════
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const DIR = 'packages/server/src/db/migrations';

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const migrationChecksum = (sqlText) =>
  crypto.createHash('sha256').update(sqlText.replace(/\r\n/g, '\n'), 'utf-8').digest('hex');

// The described tag (the newest release in this branch's history) names the bytes that superseded
// older released ones; an untagged clone has shipped nothing, so nothing is frozen.
let tag = null;
try {
  tag = git(['describe', '--tags', '--abbrev=0', '--match', 'v*']).trim();
} catch { /* nothing released */ }

const files = fs.readdirSync(path.join(ROOT, DIR)).filter((f) => f.endsWith('.sql')).sort();

// What each release tag shipped: name -> blob -> the tags that hold those bytes. Many tags share
// one migrations tree, so each tree is listed once.
const tags = git(['tag', '-l', 'v*', '--sort=creatordate']).split('\n').filter(Boolean);
const trees = tags.length ? execFileSync('git', ['cat-file', '--batch-check'], { cwd: ROOT, encoding: 'utf8', input: tags.map((t) => `${t}:${DIR}`).join('\n') + '\n' }).split('\n') : [];
const treeEntries = new Map();
const shipped = new Map();
const releasedIn = new Map();
tags.forEach((t, i) => {
  const [oid, kind] = trees[i].split(' ');
  if (kind !== 'tree') return;
  if (!treeEntries.has(oid)) {
    treeEntries.set(oid, git(['ls-tree', oid]).split('\n').filter(Boolean).map((line) => {
      const [meta, name] = line.split('\t');
      return [name, meta.split(' ')[2]];
    }));
  }
  for (const [name, blob] of treeEntries.get(oid)) {
    if (!releasedIn.has(name)) releasedIn.set(name, t);
    if (!shipped.has(name)) shipped.set(name, new Map());
    const byBlob = shipped.get(name);
    byBlob.set(blob, [...(byBlob.get(blob) ?? []), t]);
  }
});
const merged = new Set(tag ? git(['tag', '-l', 'v*', '--merged', tag]).split('\n').filter(Boolean) : []);
const after = new Set(tag ? git(['tag', '-l', 'v*', '--contains', tag]).split('\n').filter((t) => t && t !== tag) : []);
const sumOfBlob = new Map();
const blobSum = (blob) => {
  if (!sumOfBlob.has(blob)) sumOfBlob.set(blob, migrationChecksum(git(['cat-file', 'blob', blob])));
  return sumOfBlob.get(blob);
};

// Bytes a release tag shipped that differ from the tree fail, except bytes the described tag itself
// superseded (a tag in its history shipped them, it holds other bytes, and no later tag holds them): older debt, printed but
// not failed.
const changed = [];
const debt = [];
for (const name of files) {
  const byBlob = shipped.get(name);
  if (!byBlob) continue;
  const nowSum = migrationChecksum(fs.readFileSync(path.join(ROOT, DIR, name), 'utf-8'));
  const tagBlob = tag ? [...byBlob].find(([, ts]) => ts.includes(tag))?.[0] : undefined;
  const tagSum = tagBlob ? blobSum(tagBlob) : null;
  const bySum = new Map();
  for (const [blob, ts] of byBlob) {
    const sum = blobSum(blob);
    if (sum !== nowSum) bySum.set(sum, [...(bySum.get(sum) ?? []), ...ts]);
  }
  for (const [sum, ts] of bySum) {
    const row = { name, where: `released in ${ts.findLast((t) => after.has(t)) ?? ts.at(-1)}`, oldSum: sum, nowSum };
    if (tagSum !== null && sum !== tagSum && ts.some((t) => merged.has(t)) && !ts.some((t) => after.has(t))) debt.push(row);
    else changed.push(row);
  }
}

// A file any release tag shipped that this branch deleted, committed or not, is the `superseded` class: it needs a human.
const gone = [...new Set([...git(['log', '--no-renames', '--diff-filter=D', '--name-only', '--format=', '--', DIR]).split('\n'), ...git(['diff', '--no-renames', '--diff-filter=D', '--name-only', 'HEAD', '--', DIR]).split('\n')])]
  .filter((rel) => rel && !fs.existsSync(path.join(ROOT, rel)));
const removed = gone.map((rel) => path.basename(rel)).filter((name) => releasedIn.has(name)).map((name) => ({ name, tag: releasedIn.get(name) }));
// A file in no release tag sorts after every released one, so a fresh install and an updated box apply the same order.
const lastReleased = [...releasedIn.keys()].sort().at(-1);
const outOfOrder = files.filter((f) => lastReleased && f < lastReleased && !releasedIn.has(f));

console.log('── migration freeze ──');
console.log(`  ${shipped.size} migration(s) in a release tag, ${changed.length} changed, ${removed.length} removed since ${tag ?? 'the tag'}`);
if (debt.length > 0) {
  console.log(`  ⚠ ${debt.length} HISTORICAL divergence(s): a released version differs from the file, `
    + `and ${tag} had ALREADY superseded it with other bytes, so the divergence was `
    + 'created by an earlier amendment rather than by the current tree. Pre-existing debt, printed in '
    + 'full every run, not this gate\'s to fail a build over:');
  for (const d of debt) console.log(`     ${d.name}  applied ${d.oldSum.slice(0, 12)}… (${d.where}) vs now ${d.nowSum.slice(0, 12)}…`);
}
if (changed.length === 0 && removed.length === 0 && outOfOrder.length === 0) {
  console.log('✓ migration freeze: no migration a release shipped has changed, and every new one sorts after them');
  process.exit(0);
}
for (const u of changed) {
  console.error(`✗ ${u.name} differs from the bytes ${u.where}`);
  console.error(`    applied: ${u.oldSum}`);
  console.error(`    now:     ${u.nowSum}`);
}
for (const r of removed) {
  console.error(`✗ ${r.name} shipped at ${r.tag} and is GONE from the tree, the \`superseded\` class.`);
  console.error('    A box carrying that name will report a recorded migration whose file is absent.');
}
for (const f of outOfOrder) {
  console.error(`✗ ${f} is in no release tag and sorts before ${lastReleased}, which ${releasedIn.get(lastReleased)} holds: a fresh install would apply`);
  console.error('    it before that step and an updated box after it. Number it after every released file.');
}
if (changed.length || removed.length) {
  console.error('\n  A box that applied the old bytes keeps them and warns at every boot. Revert the');
  console.error('  migration and put the change in a NEW numbered file.');
}
process.exit(1);
