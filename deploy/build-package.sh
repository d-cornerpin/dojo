#!/bin/bash
set -e

# ════════════════════════════════════════
# DOJO Platform — Build Deployable Package
# Run this on the development machine
# ════════════════════════════════════════

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DIST_DIR="$SCRIPT_DIR/dist"
OUTPUT_NAME="dojo-platform"

# Same convention as deploy/release.sh: a build that cannot ship a correct package says which
# file is wrong and stops, rather than producing one that is quietly missing something.
fail() { echo "" >&2; echo "❌ $*" >&2; exit 1; }

echo "🥋 Building DOJO Platform package..."
echo ""

# Clean previous build
rm -rf "$DIST_DIR"
mkdir -p "$DIST_DIR/$OUTPUT_NAME"

cd "$PROJECT_ROOT"

# Build all packages
echo "📦 Building shared types..."
npm run build -w packages/shared

echo "📦 Building server..."
npm run build -w packages/server

echo "📦 Building dashboard..."
npm run build -w packages/dashboard

# Build watchdog
echo "📦 Building watchdog..."
cd "$PROJECT_ROOT/watchdog"
rm -rf dist
npx tsc || fail "the watchdog did not compile (the reason is above). A package without a working watchdog cannot roll an update back. Nothing was shipped."
[[ -f dist/index.js ]] || fail "the watchdog build produced no dist/index.js, which is the file the installed service runs. Nothing was shipped."
cd "$PROJECT_ROOT"

# Assemble package
echo "📋 Assembling package..."

DEST="$DIST_DIR/$OUTPUT_NAME"

# Platform
mkdir -p "$DEST/platform/packages/server"
mkdir -p "$DEST/platform/packages/dashboard"
mkdir -p "$DEST/platform/packages/shared"
cp "$PROJECT_ROOT/package.json" "$DEST/platform/"
cp "$PROJECT_ROOT/package-lock.json" "$DEST/platform/" 2>/dev/null || true

# WHICH COMMIT PRODUCED THESE BYTES. Beside the platform manifest, so `boot-stamp.ts`'s walk
# finds it from either `dist/` or `src/`. This is the ONLY way a user's box can answer "what code
# is this?": it has no repository, so a git call there would be wrong and would usually fail.
# Resolved HERE, at package time, where a checkout genuinely exists. `unknown` rather than a
# failure if this is somehow built outside one — the reader treats a non-sha as absent.
BUILD_SHA="$(git -C "$PROJECT_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
node -e "
  const fs = require('fs');
  fs.writeFileSync('$DEST/platform/build-info.json', JSON.stringify({
    sha: '$BUILD_SHA',
    version: require('$PROJECT_ROOT/package.json').version,
    builtAt: new Date().toISOString(),
  }, null, 2) + '\n');
"
cp -r "$PROJECT_ROOT/packages/server/dist" "$DEST/platform/packages/server/"
cp "$PROJECT_ROOT/packages/server/package.json" "$DEST/platform/packages/server/"
# Copy migrations to where the compiled code expects them (dist/db/migrations)
mkdir -p "$DEST/platform/packages/server/dist/db"
cp -r "$PROJECT_ROOT/packages/server/src/db/migrations" "$DEST/platform/packages/server/dist/db/migrations"
# ── HAND-WRITTEN TOOL MANUALS, TO WHERE THE COMPILED GENERATOR LOOKS FOR THEM ──
# `tools/index-generator.ts` resolves overrides from its OWN module directory —
# `path.resolve(__dirname, './docs')` — which is `src/tools/docs` under tsx in development and
# `dist/tools/docs` in a packaged install (`tsconfig`: rootDir `src`, outDir `dist`). `tsc`
# does not copy `.md` files and this script never did either, so on every installed box
# `fs.existsSync` was false and every tool with a hand-written manual silently fell back to the
# GENERATED doc — `load_tool_docs` served the short version of `dojo_report` and `image_create` to
# every agent, on every box, and nothing said so. (A third manual, `image_generate_internal.md`,
# was in that directory when this was measured; it named an unregistered tool, so it was the one
# file the defect could not hurt, and it was retired at T85.) The runtime
# CANNOT tell "no override was ever written" from "the override was lost in packaging", which is
# why the fix is here rather than there. Identical problem, landing spot and reason as the
# migrations copy directly above.
DOCS_SRC="$PROJECT_ROOT/packages/server/src/tools/docs"
# NON-VACUITY, BEFORE THE COPY. An empty or moved source directory must not reach the check
# below and pass it by having nothing to check — and it must say so in this script's own words
# rather than as `cp`'s "No such file or directory", which is what it did when measured.
[[ -n "$(find "$DOCS_SRC" -maxdepth 1 -name '*.md' -print -quit 2>/dev/null)" ]] \
    || fail "no hand-written tool manuals in $DOCS_SRC — either that directory moved (and this copy now ships nothing) or the packaging check below would prove nothing. Nothing was shipped."
mkdir -p "$DEST/platform/packages/server/dist/tools/docs"
cp "$DOCS_SRC/"*.md "$DEST/platform/packages/server/dist/tools/docs/"
# ...AND THE BUILD REFUSES TO PRODUCE A PACKAGE THAT IS MISSING ONE — ASKING THE ARTIFACT, NOT
# THIS SCRIPT. The check below does NOT reuse the destination the copy above wrote to: it takes
# the COMPILED generator out of the package and re-runs that module's own two lines
# (`path.dirname(fileURLToPath(import.meta.url))` then `path.resolve(__dirname, './docs')`) with
# `import.meta.url` standing in for the packaged file's own URL, then requires every `.md` in the
# source directory to be present at the directory that computation produces, by NAME and with a
# non-zero count. MEASURED, NOT ASSUMED: written first as a check against the same variable the
# copy used, it PASSED a mutant that copied the manuals into `dist/docs` — shipped somewhere,
# invisible to the runtime — which is the failure `deploy/checks/check-shipped-souls.mjs` exists
# to state: ask where the code looks, never where the script meant to put it.
node --input-type=module -e '
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const [gen, src] = process.argv.slice(1);
const die = (m) => { console.error(m); process.exit(1); };
if (!fs.existsSync(gen)) die(`the package carries no compiled tool-doc generator at ${gen}`);
// SELF-CHECK: this recomputation mirrors source that can change. If the generator stops
// resolving its overrides from its own directory, the mirror is wrong and must be rewritten
// rather than silently measuring the wrong place.
// (`\x27` is the single quote: this whole script is single-quoted for the shell, so it cannot
// be written literally. Spelled as `.` first, which MATCHED `\x27../docs\x27` — a generator
// resolving somewhere else entirely — so the wildcard was the wrong tool here too.)
if (!/TOOL_DOCS_SOURCE_DIR = path\.resolve\(__dirname, ["\x27]\.\/docs["\x27]\)/.test(fs.readFileSync(gen, "utf8"))) {
  die(`${gen} no longer resolves its overrides as path.resolve(__dirname, "./docs") — this packaging check mirrors that line and must be updated with it`);
}
const dir = path.resolve(path.dirname(fileURLToPath(pathToFileURL(gen).href)), "./docs");
const want = fs.readdirSync(src).filter((f) => f.endsWith(".md")).sort();
if (want.length === 0) die(`no hand-written tool manuals in ${src} — this check would pass by having nothing to check`);
const missing = want.filter((f) => !fs.existsSync(path.join(dir, f)));
if (missing.length > 0) die(`${missing.join(", ")} did not reach ${dir}, which is where the compiled generator looks`);
console.log(`   ✓ ${want.length} tool manual(s) present where the compiled generator resolves them: ${want.join(" ")}`);
' "$DEST/platform/packages/server/dist/tools/index-generator.js" "$DOCS_SRC" \
    || fail "the hand-written tool manuals did not reach the place the packaged generator reads them from (detail above). Every installed box would silently serve the generated doc instead. Nothing was shipped."
# Copy startup scripts (ensure-system-deps.sh runs on every server boot
# from the platform tree, so it ships with every update).
mkdir -p "$DEST/platform/packages/server/scripts"
cp "$PROJECT_ROOT/packages/server/scripts/ensure-system-deps.sh" "$DEST/platform/packages/server/scripts/"
chmod +x "$DEST/platform/packages/server/scripts/ensure-system-deps.sh"
cp -r "$PROJECT_ROOT/packages/dashboard/dist" "$DEST/platform/packages/dashboard/"
cp "$PROJECT_ROOT/packages/dashboard/package.json" "$DEST/platform/packages/dashboard/"
cp -r "$PROJECT_ROOT/packages/shared/dist" "$DEST/platform/packages/shared/"
# The repo's shared package.json points main/types at ./src/index.ts so dev (tsx)
# and typecheck resolve the live TypeScript. But the package ships only dist/, not
# src/, and production runs compiled node (which cannot import a .ts file). Rewrite
# the shipped manifest to point at the built dist so runtime resolution succeeds.
node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('$PROJECT_ROOT/packages/shared/package.json','utf8'));p.main='./dist/index.js';p.types='./dist/index.d.ts';fs.writeFileSync('$DEST/platform/packages/shared/package.json',JSON.stringify(p,null,2)+'\n');"

# Templates
mkdir -p "$DEST/platform/templates"
cp "$PROJECT_ROOT/templates/"*.md "$DEST/platform/templates/"

# The Mac's own voice, at the same path below platform/ as in the repository.
echo "📦 Building the voice program..."
bash "$PROJECT_ROOT/voice-helper/build.sh" || fail "the voice program did not build (the reason is above). Nothing was shipped."
mkdir -p "$DEST/platform/voice-helper"
cp -R "$PROJECT_ROOT/voice-helper/build" "$DEST/platform/voice-helper/"
VOICE="$DEST/platform/voice-helper/build/dojo-voice"
[[ "$("$VOICE" 2>&1)" == *"usage: dojo-voice"* ]] || fail "the packaged voice program does not run. Nothing was shipped."
[[ "$(vtool -show-build "$VOICE" | grep -c 'minos 13\.0$')" == 2 ]] || fail "the voice program is not Apple silicon and Intel for macOS 13. Nothing was shipped."
! grep -qaF "$HOME" "$VOICE" || fail "the voice program names a folder of this Mac's user. Nothing was shipped."

# Watchdog (SIBLING copy, install.sh uses this on a fresh install)
mkdir -p "$DEST/watchdog"
cp -r "$PROJECT_ROOT/watchdog/dist" "$DEST/watchdog/"
cp "$PROJECT_ROOT/watchdog/package.json" "$DEST/watchdog/"

# Watchdog (BUNDLED INSIDE platform/, closes the in-app-update delivery gap).
# The in-app updater only rewrites ~/.dojo/platform, so the watchdog living at
# ~/.dojo/watchdog was never refreshed by an update. Shipping the built watchdog
# inside platform/ lets the platform self-install it (services/watchdog-refresh.ts,
# before migrations on the next boot) so the new watchdog rides along inside the one
# directory the updater actually installs. node_modules is intentionally omitted
# (mirrors the sibling copy above + install.sh, which runs `npm ci` in
# ~/.dojo/watchdog); the refresh preserves the already-compiled node_modules there.
mkdir -p "$DEST/platform/watchdog-dist"
cp -r "$PROJECT_ROOT/watchdog/dist" "$DEST/platform/watchdog-dist/"
cp "$PROJECT_ROOT/watchdog/package.json" "$DEST/platform/watchdog-dist/"
# Version marker read by the boot-time refresh: "<platformVersion> <distHash>".
# The platform version drives the "is the bundle newer" decision; the content hash
# lets a same-version watchdog rebuild still trigger a refresh. Deterministic
# ordering so the hash is stable across builds of identical output.
PLATFORM_VERSION="$(node -e "console.log(require('$PROJECT_ROOT/package.json').version)")"
WATCHDOG_HASH="$(cd "$DEST/platform/watchdog-dist" && find dist package.json -type f -print0 2>/dev/null | sort -z | xargs -0 cat 2>/dev/null | shasum -a 256 | cut -c1-16)"
printf '%s %s\n' "$PLATFORM_VERSION" "$WATCHDOG_HASH" > "$DEST/platform/watchdog-dist/watchdog.version"

# Build menu bar app
echo "📦 Building menu bar app..."
cd "$PROJECT_ROOT/menubar"
bash build.sh
cd "$PROJECT_ROOT"

# Deploy scripts + app
cp "$SCRIPT_DIR/install.sh" "$DEST/"
cp "$SCRIPT_DIR/uninstall.sh" "$DEST/"
cp -r "$SCRIPT_DIR/scripts" "$DEST/"
cp -r "$SCRIPT_DIR/launchd" "$DEST/"

# Menu bar app + icon. The icon now lives inside the repo (deploy/dojologo.pdf);
# the old external path ($PROJECT_ROOT/..) is only a legacy fallback. Sourcing
# it from outside the repo is what lost the icon when the workspace moved
# machines. The app bundle already embeds the icon (see menubar/build.sh); this
# copy is the ~/.dojo/ runtime fallback used by install.sh.
cp -r "$PROJECT_ROOT/menubar/build/DOJO.app" "$DEST/DOJO.app"
ICON_PDF="$SCRIPT_DIR/dojologo.pdf"
[[ -f "$ICON_PDF" ]] || ICON_PDF="$(cd "$PROJECT_ROOT/.." && pwd)/dojologo.pdf"
if [[ -f "$ICON_PDF" ]]; then
    cp "$ICON_PDF" "$DEST/dojologo.pdf"
fi

# README
cat > "$DEST/README.md" << 'READMEEOF'
# Agent D.O.J.O.: Delegated Operations & Job Orchestration

## Quick Start

1. Unzip this archive
2. Open Terminal
3. Run: `cd dojo-platform && bash install.sh`
4. The setup wizard will open in your browser

## Requirements

- macOS 13+ (Ventura or later)
- 16GB RAM minimum (the Dojo runs two small local models of its own)
- Internet connection (for initial setup)

## After Install

- Dashboard: http://localhost:3001
- Start: `~/.dojo/scripts/start.sh`
- Stop: `~/.dojo/scripts/stop.sh`
- Status: `~/.dojo/scripts/status.sh`
- Uninstall: `~/.dojo/scripts/uninstall.sh`

## Data Location

All data stored in `~/.dojo/`:
- `data/dojo.db`: Database
- `secrets.yaml`: API keys and the credential master key (plaintext, owner-only permissions, back it up as carefully as you would a password file)
- `prompts/`: Customizable agent prompts
- `techniques/`: Learned techniques
- `logs/`: Application logs
READMEEOF

chmod +x "$DEST/install.sh"
chmod +x "$DEST/uninstall.sh"
chmod +x "$DEST/scripts/"*.sh

# Create zip
echo "📦 Creating zip archive..."
cd "$DIST_DIR"
zip -r "$OUTPUT_NAME.zip" "$OUTPUT_NAME/" -x "*/node_modules/*" "*/.*"

# Build .pkg installer
echo "📦 Building .pkg installer..."
cd "$DIST_DIR"

# Create component package (installs to temp location)
pkgbuild \
    --root "$OUTPUT_NAME" \
    --identifier com.dojo.platform \
    --version 1.0 \
    --install-location /tmp/dojo-install \
    --scripts "$SCRIPT_DIR/pkg-scripts" \
    dojo-component.pkg

# Create final product package with welcome/license/conclusion screens
productbuild \
    --distribution "$SCRIPT_DIR/distribution.xml" \
    --resources "$SCRIPT_DIR/pkg-resources" \
    --package-path "$DIST_DIR" \
    "Agent-DOJO-Installer.pkg"

# Clean up intermediate
rm -f dojo-component.pkg

echo ""
echo "════════════════════════════════════════"
echo "✅ Build complete!"
echo "════════════════════════════════════════"
echo ""
echo "  Zip:       $DIST_DIR/$OUTPUT_NAME.zip ($(du -sh "$OUTPUT_NAME.zip" | cut -f1))"
echo "  Installer: $DIST_DIR/Agent-DOJO-Installer.pkg ($(du -sh "Agent-DOJO-Installer.pkg" | cut -f1))"
echo ""
echo "  Zip method:  unzip → cd dojo-platform → bash install.sh"
echo "  Pkg method:  double-click Agent-DOJO-Installer.pkg"
