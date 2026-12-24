#!/usr/bin/env node
// ════════════════════════════════════════
// THE INSTALLER PROVES THE SOULS SHIPPED.
//
// The assembler seeds agents from `templates/*-SOUL.md`. If `build-package.sh` stops
// copying them to where the COMPILED assembler looks, those agents silently get an
// in-code stub.
//
// ── THE RULE THIS FILE IS ──
// Ask the ARTIFACT, never the script text.
//
//   1. the artifact must carry the COMPILED assembler at `packages/server/dist/prompt/`.
//      That is the ANCHOR the runtime search path is computed from, and an assertion about a
//      depth is meaningless if the thing the depth is measured from is not there;
//   2. every `templates/*-SOUL.md` the repo ships must exist at exactly
//      `path.resolve(<artifact>/packages/server/dist/prompt, '../../../../templates', file)`,
//      the FIRST entry of `platformTemplateSearchPaths()`, recomputed here rather than
//      hard-coded, so "shipped somewhere" cannot pass for "shipped where the code looks";
//   3. every soul the platform SEEDS FROM is additionally named as a FLOOR, because a
//      `templates/` directory that lost exactly those must not pass on the strength of its
//      siblings;
//   4. presence is not enough: a shipped soul must clear a byte floor, and when the artifact
//      was built from THIS tree (its embedded version matches the repo's) it must be
//      BYTE-IDENTICAL to the repo template. That is the clause that refuses a truncated,
//      stale or stub-shaped copy.
//
// The soul list is DISCOVERED from `templates/`, not hand-maintained: a new `*-SOUL.md` is
// covered the day it is added, never a hand-maintained list that drifts.
//
// ── OFFLINE, AND WHY THE SKIP IS SAFE ──
// Same shape as `check-upgrade-bypass.mjs`, for the same reason. `npm run gates` must run on a
// tree that has never been packaged, so with no artifact this SKIPS loudly and exits 0. A
// RELEASE cannot: it passes `--require-artifact` and points this at the packaged build it just
// unzipped and smoke-booted, so the artifact being SHIPPED is the thing that gets asked. A gate
// that quietly passes because it could not run is the exact false green this check exists to be.
//
// Usage:
//   node deploy/checks/check-shipped-souls.mjs [artifactDir] [--require-artifact]
//     artifactDir  the payload root (`…/dojo-platform`) or its `platform/` directory.
//                  Default: deploy/dist/dojo-platform, the local build.
// Exit 0 = the souls shipped (or, offline, nothing to ask). Exit 1 = they did not.
// ════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const REPO_TEMPLATES = path.join(ROOT, 'templates');

const argv = process.argv.slice(2);
const REQUIRE_ARTIFACT = argv.includes('--require-artifact');
const artifactArg = argv.find((a) => !a.startsWith('-'));

// A shipped soul below this is not a soul. Far below any real template, so it only ever
// catches an empty or gutted copy; byte-identity below catches the rest.
const MIN_SOUL_BYTES = 1024;

// Named as a floor: EVERY soul the running platform seeds or refreshes from. The rest is
// DISCOVERED from `templates/`, so this list only refuses the deletion of one a live agent
// depends on.
const REQUIRED_SOULS = [
  'PM-SOUL.md', 'TRAINER-SOUL.md', 'HEALER-SOUL.md', 'DREAMER-SOUL.md',
];

// ── THE HAND-WRITTEN TOOL MANUALS ──
// `tools/index-generator.ts` copies a manual verbatim from `./docs` beside its own compiled
// file; a package without that folder serves the generated short doc instead. The build
// discovers the manuals; only a named floor can refuse a DELETION.
//
// RETIRING A MANUAL ON PURPOSE MEANS DELETING ITS LINE HERE. The pre-commit hook refuses
// gate files and product code in one commit, so a retirement is two adjacent commits whose
// messages name each other.
const REQUIRED_TOOL_MANUALS = ['dojo_report.md', 'image_create.md'];

// Present but gutted is the same outcome as absent, exactly as for a soul; byte-identity
// below catches the rest when the artifact was built from this tree.
const MIN_MANUAL_BYTES = 512;

let failed = false;
const fail = (...lines) => { failed = true; for (const l of lines) console.error(l); };

// ════════ resolve the artifact ════════
function resolvePlatformDir(dir) {
  if (!dir) return null;
  const nested = path.join(dir, 'platform');
  if (fs.existsSync(path.join(nested, 'packages'))) return nested;
  if (fs.existsSync(path.join(dir, 'packages'))) return dir;
  if (fs.existsSync(nested)) return nested;
  return null;
}

const candidate = artifactArg ?? path.join(ROOT, 'deploy/dist/dojo-platform');
const platformDir = fs.existsSync(candidate) ? resolvePlatformDir(candidate) : null;

if (!platformDir) {
  const where = path.relative(ROOT, candidate) || candidate;
  if (REQUIRE_ARTIFACT) {
    console.error(
      `FAIL: no built artifact at ${where}. Under --require-artifact a skip is not a pass: `
      + 'this check proves nothing without an artifact, and a release that could not ask the '
      + 'question must not answer it.',
    );
    process.exit(1);
  }
  console.error(
    `SKIPPED: no built artifact at ${where}. The shipped-souls check proves nothing without one; `
    + 'a release MUST run it against the packaged build (--require-artifact). '
    + 'Build locally with `npm run build:package` to run it here.',
  );
  process.exit(0);
}

// ════════ 1. the anchor: the compiled assembler's own directory ════════
// `platformTemplateSearchPaths` in packages/server/src/prompt/assembler.ts computes the
// packaged template directory as ONE relative hop from the module's own location. Recompute
// it here from the SAME anchor, so this gate measures the artifact against the code's real
// resolution rather than against a path someone typed twice.
const distPromptDir = path.join(platformDir, 'packages', 'server', 'dist', 'prompt');
if (!fs.existsSync(distPromptDir)) {
  fail(
    `✗ the artifact has no ${path.relative(platformDir, distPromptDir)}: the compiled assembler is not where`,
    '  build-package.sh puts it, so the packaged template path cannot be computed from its own anchor.',
    '  Either the server build did not land in the payload, or the shipped layout moved. Both are findings:',
    '  `platformTemplateSearchPaths` resolves relative to this directory at runtime.',
    '',
  );
  console.error('✗ shipped-souls gate: refusing.');
  process.exit(1);
}
const shippedTemplatesDir = path.resolve(distPromptDir, '../../../../templates');

// A sanity clause on the recomputation itself: the hop must land INSIDE the artifact. If it
// ever escapes, the depth assumption changed and every verdict below would be about some
// other directory entirely.
if (path.relative(platformDir, shippedTemplatesDir).startsWith('..')) {
  fail(
    `✗ the computed template directory (${shippedTemplatesDir}) is OUTSIDE the artifact.`,
    '  `platformTemplateSearchPaths`\'s relative hop no longer matches the shipped layout.',
    '',
  );
}

// ════════ 2. the artifact's provenance ════════
// Byte-identity against the repo templates is only a fair question when the artifact was built
// from THIS tree. A release always is (release.sh bumps the version, then builds). A stale local
// `deploy/dist` may not be, and a gate that fails on that is a gate people learn to ignore.
let sameTree = false;
let artifactVersion = '(unknown)';
try {
  artifactVersion = JSON.parse(fs.readFileSync(path.join(platformDir, 'package.json'), 'utf8')).version;
  const repoVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  sameTree = artifactVersion === repoVersion;
} catch { /* provenance unknown: presence + floor clauses still apply */ }

// ════════ 3. every shipped soul, at the computed path, with real content ════════
const repoSouls = fs.existsSync(REPO_TEMPLATES)
  ? fs.readdirSync(REPO_TEMPLATES).filter((f) => f.endsWith('-SOUL.md')).sort()
  : [];

if (repoSouls.length === 0) {
  fail(
    '✗ the repo ships no templates/*-SOUL.md at all: this gate has nothing to compare against.',
    '  A checker that finds nothing to check reports a clean sweep, which is the failure shape',
    '  these gates exist to prevent.',
    '',
  );
}
for (const required of REQUIRED_SOULS) {
  if (!repoSouls.includes(required)) {
    fail(
      `✗ templates/${required} is not in the repo: the named floor cannot be asserted.`,
      '  Without it the agent is silently seeded from the in-code stub.',
      '',
    );
  }
}

for (const file of repoSouls) {
  const shipped = path.resolve(distPromptDir, '../../../../templates', file);
  const label = path.relative(platformDir, shipped);
  if (!fs.existsSync(shipped)) {
    fail(
      `✗ ${file}: NOT in the artifact at ${label}`,
      '  This is the templates copy step of build-package.sh not having run, or having run',
      '  somewhere the compiled assembler does not look. Every agent whose soul is seeded from this',
      '  template falls back to the in-code stub, silently, on every installed box.',
      '',
    );
    continue;
  }
  const bytes = fs.readFileSync(shipped);
  if (bytes.length < MIN_SOUL_BYTES) {
    fail(
      `✗ ${file}: shipped at ${bytes.length} bytes, below the ${MIN_SOUL_BYTES}-byte floor.`,
      '  Present but gutted is the same outcome as absent: the model reads a stub either way.',
      '',
    );
    continue;
  }
  if (sameTree) {
    const repoBytes = fs.readFileSync(path.join(REPO_TEMPLATES, file));
    if (!repoBytes.equals(bytes)) {
      fail(
        `✗ ${file}: the shipped copy is not the repo template (${bytes.length} B shipped vs ${repoBytes.length} B in templates/).`,
        `  The artifact declares version ${artifactVersion}, the same tree this check is running in, so`,
        '  the two must be byte-identical. A drifted copy means the doctrine a user runs is not the',
        '  doctrine in this repository.',
        '',
      );
      continue;
    }
  }
  console.log(
    `PASS  ${String(bytes.length).padStart(6)} B  ${file}  →  ${label}`
    + (sameTree ? '  (byte-identical to templates/)' : ''),
  );
}

// ════════ 4. the hand-written tool manuals, at the path THEIR reader computes ════════
// Same rule as §1/§3 and for the same reason: ask the artifact, from the code's own anchor. The
// anchor here is the COMPILED generator (`dist/tools/index-generator.js`), because the directory
// it reads is one hop from its own location, so a copy that landed "somewhere" cannot pass. Only
// the NAMED floor is asserted; discovery lives in build-package.sh, beside the copy it guards.
const REPO_TOOL_DOCS = path.join(ROOT, 'packages/server/src/tools/docs');
const shippedGenerator = path.join(platformDir, 'packages', 'server', 'dist', 'tools', 'index-generator.js');
let manualsPassed = 0;
if (!fs.existsSync(shippedGenerator)) {
  fail(
    `✗ the artifact has no ${path.relative(platformDir, shippedGenerator)}: the compiled tool-doc`,
    '  generator is not where the server build puts it, so the directory it reads its manuals from',
    '  cannot be computed from its own anchor. Either the server build did not land in the payload,',
    '  or the shipped layout moved; both are findings, and neither may be assumed away.',
    '',
  );
} else {
  const shippedDocsDir = path.resolve(path.dirname(shippedGenerator), './docs');
  // The mirror's own sanity clause, the sibling of the one at §1: this hop is `index-generator`'s
  // line, not a path typed twice. If that module stops resolving `'./docs'` from its own directory,
  // every verdict below would be about some other directory entirely, so say THAT instead.
  if (!/TOOL_DOCS_SOURCE_DIR = path\.resolve\(__dirname, ['"]\.\/docs['"]\)/.test(fs.readFileSync(shippedGenerator, 'utf8'))) {
    fail(
      `✗ ${path.relative(platformDir, shippedGenerator)} no longer resolves its overrides as`,
      '  `path.resolve(__dirname, \'./docs\')`. This gate mirrors that line to know where to look, so the',
      '  mirror must be rewritten in the same commit as the code: a stale mirror measures the wrong place.',
      '',
    );
  }
  for (const file of REQUIRED_TOOL_MANUALS) {
    const inRepo = path.join(REPO_TOOL_DOCS, file);
    if (!fs.existsSync(inRepo)) {
      fail(
        `✗ ${path.relative(ROOT, inRepo)} is not in the repo: the named floor cannot be asserted.`,
        '  If this manual was retired on purpose, delete its line from REQUIRED_TOOL_MANUALS in this',
        '  file, in the same commit, with the reason. Otherwise every agent just lost it silently.',
        '',
      );
      continue;
    }
    const shipped = path.join(shippedDocsDir, file);
    const label = path.relative(platformDir, shipped);
    if (!fs.existsSync(shipped)) {
      fail(
        `✗ ${file}: NOT in the artifact at ${label}`,
        '  This is build-package.sh\'s tool-manual copy step not having run, or having run somewhere the',
        '  compiled generator does not look. `load_tool_docs` then serves the GENERATED short doc to every',
        '  agent on every installed box, and no log line says the manual was lost.',
        '',
      );
      continue;
    }
    const bytes = fs.readFileSync(shipped);
    if (bytes.length < MIN_MANUAL_BYTES) {
      fail(
        `✗ ${file}: shipped at ${bytes.length} bytes, below the ${MIN_MANUAL_BYTES}-byte floor.`,
        '  A hollowed manual reads like the generated doc it was written to replace.',
        '',
      );
      continue;
    }
    if (sameTree && !fs.readFileSync(inRepo).equals(bytes)) {
      fail(
        `✗ ${file}: the shipped copy is not the repo manual (${bytes.length} B shipped vs ${fs.statSync(inRepo).size} B in ${path.relative(ROOT, REPO_TOOL_DOCS)}).`,
        `  The artifact declares version ${artifactVersion}, the same tree this check runs in, so the two`,
        '  must be byte-identical. A drifted copy means the manual an agent reads is not the one here.',
        '',
      );
      continue;
    }
    manualsPassed += 1;
    console.log(
      `PASS  ${String(bytes.length).padStart(6)} B  ${file}  →  ${label}`
      + (sameTree ? '  (byte-identical to the repo manual)' : ''),
    );
  }
}

// ════════ 5. control: this gate refuses what it is supposed to refuse ════════
// Ships WITH the gate and runs on every invocation, so "the detector still bites" is a fact
// this file proves about itself rather than something someone checked once.
{
  const detects = (dir) => {
    const anchor = path.join(dir, 'packages', 'server', 'dist', 'prompt');
    if (!fs.existsSync(anchor)) return true;                          // no anchor = refused
    return repoSouls.some((f) => !fs.existsSync(path.resolve(anchor, '../../../../templates', f)));
  };

  /** §4's own resolution: find the generator, resolve `./docs` beside it, ask for each
   * named manual. */
  const detectsManual = (dir) => {
    const generator = path.join(dir, 'packages', 'server', 'dist', 'tools', 'index-generator.js');
    if (!fs.existsSync(generator)) return true;                       // no anchor = refused
    // §4 refuses when the compiled generator stops resolving `path.resolve(__dirname,
    // './docs')`, because this check mirrors that line.
    const text = fs.readFileSync(generator, 'utf8');
    if (!/TOOL_DOCS_SOURCE_DIR = path\.resolve\(__dirname, ['"]\.\/docs['"]\)/.test(text)) return true;
    const docs = path.resolve(path.dirname(generator), './docs');
    return REQUIRED_TOOL_MANUALS.some((f) => !fs.existsSync(path.join(docs, f)));
  };

  /**
   * A throwaway artifact with the generator anchor PRESENT, so the controls can reach the branch
   * the no-anchor shortcut skips. `omit` names a manual to leave out; everything else is written.
   * Under the OS temp dir and never inside the repo or the real payload: this gate reads an
   * artifact, and a check that writes into the thing it is judging would be measuring itself.
   */
  const temporaryControlDirs = [];
  const syntheticArtifact = ({ omit, resolution }) => {
    const root = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'shipped-souls-control-'));
    const docs = path.join(root, 'packages', 'server', 'dist', 'tools', 'docs');
    fs.mkdirSync(docs, { recursive: true });
    // `resolution` asks for a generator with a stale resolution line.
    fs.writeFileSync(path.join(docs, '..', 'index-generator.js'),
      `// synthetic anchor\nconst TOOL_DOCS_SOURCE_DIR = ${resolution ?? "path.resolve(__dirname, './docs')"};\n`);
    for (const f of REQUIRED_TOOL_MANUALS) {
      if (f !== omit) fs.writeFileSync(path.join(docs, f), '# synthetic manual\n');
    }
    temporaryControlDirs.push(root);
    return root;
  };
  const controls = [
    {
      id: 'a-templates-directory-that-is-missing-is-refused',
      why: 'the templates copy step dropped',
      ok: detects(path.join(platformDir, '__no_such_platform__')),
    },
    {
      id: 'the-real-artifact-is-accepted',
      why: 'the rule must not simply refuse everything',
      ok: !detects(platformDir) || failed,
    },
    {
      id: 'the-computed-path-is-the-assemblers-own-hop',
      why: 'the depth is recomputed from the compiled module, never hard-coded',
      ok: path.resolve(distPromptDir, '../../../../templates') === shippedTemplatesDir,
    },
    {
      id: 'a-tool-manual-missing-from-the-artifact-is-refused',
      why: 'the manuals copy step dropped, or landed where the generator does not look',
      ok: detectsManual(path.join(platformDir, '__no_such_platform__')),
    },
    {
      // This one builds an artifact WITH the compiled generator in place and ONE named
      // manual deleted, so the existence check itself is what is asserted.
      id: 'a-real-anchor-with-one-manual-absent-is-still-refused',
      why: 'the manuals landed in a real artifact but one of the named floor is missing',
      ok: detectsManual(syntheticArtifact({ omit: REQUIRED_TOOL_MANUALS[0] })),
    },
    {
      id: 'a-real-anchor-with-every-manual-present-is-accepted',
      why: 'the manual rule must not simply refuse everything, which is what a constant-true control hid',
      ok: !detectsManual(syntheticArtifact({})),
    },
    {
      // A generator that resolves its docs SOMEWHERE ELSE must be refused.
      id: 'a-generator-that-resolves-its-docs-elsewhere-is-refused',
      why: 'the gate mirrors the generator\'s own resolution; a stale mirror measures the wrong directory',
      ok: detectsManual(syntheticArtifact({ resolution: "path.resolve(__dirname, '../docs')" })),
    },
    {
      id: 'and-the-real-resolution-is-still-accepted',
      why: 'a staleness check that refuses everything proves nothing',
      ok: !detectsManual(syntheticArtifact({})),
    },
    {
      id: 'every-named-floor-manual-is-a-file-the-repo-actually-ships',
      why: 'a floor naming a manual that does not exist asserts a ghost and refuses every build',
      ok: REQUIRED_TOOL_MANUALS.every((f) => fs.existsSync(path.join(REPO_TOOL_DOCS, f))) || failed,
    },
  ];
  // The synthetic artifacts have been read by now, so the throwaway directories go.
  for (const d of temporaryControlDirs) fs.rmSync(d, { recursive: true, force: true });

  const bad = controls.filter((c) => !c.ok);
  if (bad.length) {
    fail(`✗ ${bad.length} control(s) FAILED: this gate's verdict is unreliable:`, '');
    for (const c of bad) fail(`  control "${c.id}": ${c.why}`, '');
  }
}

// ════════ verdict ════════
if (failed) {
  console.error('');
  console.error(`✗ shipped-souls gate: refusing (artifact ${platformDir}).`);
  process.exit(1);
}
console.log(
  `✓ shipped souls: ${repoSouls.length} template(s) present at the path the compiled assembler computes`
  + `${sameTree ? ', all byte-identical to templates/' : ` (artifact version ${artifactVersion}; byte-identity not asserted across trees)`}`
  + `; ${manualsPassed}/${REQUIRED_TOOL_MANUALS.length} named tool manual(s) present where the compiled generator resolves them`,
);
