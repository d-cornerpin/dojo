#!/bin/bash
# ════════════════════════════════════════
# Agent D.O.J.O. — System dependency installer
# ════════════════════════════════════════
#
# Single source of truth for the brew packages DOJO needs but can't
# install via npm. Called from:
#   - install.sh (fresh installs / .pkg reinstalls)
#   - ensure-system-deps.ts at server STARTUP (so updates self-heal on
#     the next launchd reboot, regardless of which version's update.ts
#     shipped the files)
#
# Idempotent: skips anything already installed. Safe to run repeatedly.
#
# Output contract — the TS wrapper parses two machine-readable markers:
#   INSTALLED:<pkg>  emitted once per freshly-installed package
#   FAILED:<pkg>     emitted once per package that failed to install
# Don't change these markers without updating the parser in
# services/ensure-system-deps.ts.

# Note: intentionally NOT using set -e. brew exits non-zero in many
# normal cases (e.g. already-installed), which would kill the script.

# ── Can this imsg send? (`--check-imsg <path>`: the server asks this, so there is one probe) ─────
# Its PhoneNumberKit bundle must sit beside the real program (without it every send crashes), and its `send`
# command must exist: `imsg send` with no recipient stops at "Missing required option" before anything is sent.
imsg_can_send() {
    local real; real=$(readlink -f "$(command -v "$1")" 2>/dev/null) && [ -n "$real" ] || return 1
    [ -d "${real%/*}/PhoneNumberKit_PhoneNumberKit.bundle" ] && "$real" send 2>&1 | grep -q 'Missing required option'
}
if [ "$1" = "--check-imsg" ]; then imsg_can_send "$2"; exit; fi

# ── PATH for launchd / Terminal contexts ───────────────────────────
# launchd starts with a minimal PATH so brew isn't discoverable; the caller's own PATH still comes first.
export PATH="$PATH:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/local/sbin"

if ! command -v brew &>/dev/null; then
    echo "❌ Homebrew not installed. Cannot install system dependencies."
    echo "   Run install.sh first, or install Homebrew manually: https://brew.sh"
    exit 1
fi

# ── Required brew packages ─────────────────────────────────────────
# Add new system deps here as the platform needs them. Comments
# document which DOJO feature each one enables.

REQUIRED_BREW_PACKAGES=(
    whisper-cpp     # Voice mode: speech-to-text (added in v2.6)
)

# ── Install loop ────────────────────────────────────────────────────

INSTALLED_COUNT=0
SKIPPED_COUNT=0
FAILED_COUNT=0

for pkg in "${REQUIRED_BREW_PACKAGES[@]}"; do
    if brew list "$pkg" &>/dev/null; then
        echo "✅ $pkg already installed"
        ((SKIPPED_COUNT++))
        continue
    fi

    echo "📦 Installing $pkg..."
    if brew install "$pkg"; then
        echo "✅ $pkg installed"
        echo "INSTALLED:$pkg"
        ((INSTALLED_COUNT++))
    else
        echo "⚠️  Failed to install $pkg — feature relying on it will be unavailable"
        echo "FAILED:$pkg"
        ((FAILED_COUNT++))
    fi
done

# ── imsg (iMessage CLI: text + attachments) ─────────────────────────
# Built from one pinned release and pinned dependency versions, never the newest code (Commander 0.3 removes
# every command from imsg 0.11.1). An installed imsg that cannot send is rebuilt. The build is staged with its
# bundle in a temporary folder and probed there; only a build that can send replaces the program in use, and
# any failure leaves that program exactly as it was.
IMSG_REPO="https://github.com/steipete/imsg.git"
IMSG_TAG="v0.11.1"
IMSG_COMMIT="f97a116dc8dff0909a77d18d536a6d45d9bde9a5"
IMSG_PINS=(Commander@0.2.4 PhoneNumberKit@4.3.0 SQLite.swift@0.17.0)
imsg_pin_deps() { local p; for p in "${IMSG_PINS[@]}"; do swift package resolve "${p%@*}" --version "${p#*@}" || return 1; done; }
if imsg_can_send imsg; then
    echo "✅ imsg already installed and can send"
    ((SKIPPED_COUNT++))
else
    echo "📦 Building imsg $IMSG_TAG (iMessage CLI)..."
    IMSG_WORK=$(mktemp -d); IMSG_SRC="$IMSG_WORK/src"; IMSG_STAGE="$IMSG_WORK/stage"; IMSG_WHY=""; IMSG_SWAP=""
    if ! command -v git &>/dev/null; then IMSG_WHY="git is not installed"
    elif ! git clone --quiet --depth 1 --branch "$IMSG_TAG" "$IMSG_REPO" "$IMSG_SRC" &>/dev/null; then IMSG_WHY="its source could not be downloaded"
    elif [ "$(git -C "$IMSG_SRC" rev-parse HEAD 2>/dev/null)" != "$IMSG_COMMIT" ]; then IMSG_WHY="the downloaded source is not the pinned commit"
    # Built for this Mac's chip only: imsg's universal `make build` cannot link Intel on a toolchain without Intel libraries.
    elif ! IMSG_LOG=$(cd "$IMSG_SRC" && { scripts/generate-version.sh && swift package resolve && imsg_pin_deps && scripts/patch-deps.sh && swift build -c release --product imsg && codesign --force --sign - --entitlements Resources/imsg.entitlements --identifier com.steipete.imsg .build/release/imsg; } 2>&1); then
        IMSG_WHY="the build failed ($( (grep -m1 'error:' <<<"$IMSG_LOG" || tail -n1 <<<"$IMSG_LOG") | sed "s|$IMSG_SRC/||g" | cut -c1-200))"
    else
        mkdir -p "$IMSG_STAGE" && cp "$IMSG_SRC/.build/release/imsg" "$IMSG_STAGE/imsg"
        cp -R "$IMSG_SRC"/.build/release/*.bundle "$IMSG_STAGE"/ 2>/dev/null
        if ! imsg_can_send "$IMSG_STAGE/imsg"; then IMSG_WHY="the new build cannot send"
        else
            # Over the program in use (repairs in place), else the first writable folder the engine looks in.
            IMSG_DEST=""
            if command -v imsg &>/dev/null; then IMSG_DEST="$(dirname "$(command -v imsg)")"
            else for d in /opt/homebrew/bin /usr/local/bin "$HOME/.dojo/bin"; do
                mkdir -p "$d" 2>/dev/null; if [ -w "$d" ]; then IMSG_DEST="$d"; break; fi
            done; fi
            IMSG_NEW="$IMSG_DEST/.imsg-new"
            rm -rf "$IMSG_NEW" 2>/dev/null
            if [ -z "$IMSG_DEST" ] || ! cp -R "$IMSG_STAGE" "$IMSG_NEW" 2>/dev/null; then IMSG_WHY="no folder for it can be written"
            else
                # Copied beside the old one first, then swapped in by rename: bundles first, binary last, stop at a failure.
                IMSG_SWAP=1
                for b in "$IMSG_NEW"/*.bundle; do
                    rm -rf "$IMSG_DEST/${b##*/}" 2>/dev/null
                    mv -f "$b" "$IMSG_DEST"/ 2>/dev/null || { IMSG_WHY="its resource bundle could not be moved into $IMSG_DEST"; break; }
                done
                [ -z "$IMSG_WHY" ] && { mv -f "$IMSG_NEW/imsg" "$IMSG_DEST/imsg" 2>/dev/null || IMSG_WHY="it could not be moved into $IMSG_DEST"; }
            fi
            rm -rf "$IMSG_NEW" 2>/dev/null
        fi
    fi
    rm -rf "$IMSG_WORK" 2>/dev/null
    if [ -z "$IMSG_WHY" ]; then
        echo "✅ imsg $IMSG_TAG installed with its resource bundle → $IMSG_DEST"
        echo "INSTALLED:imsg"
        ((INSTALLED_COUNT++))
    else
        IMSG_LEFT="The program in place is unchanged"; [ -n "$IMSG_SWAP" ] && IMSG_LEFT="The program in place may be partly replaced"
        command -v imsg &>/dev/null || IMSG_LEFT="No imsg program is in place"
        echo "⚠️  The new imsg was not installed: $IMSG_WHY. $IMSG_LEFT; iMessage text still works through AppleScript."
        echo "FAILED:imsg"
        ((FAILED_COUNT++))
    fi
fi

echo ""
echo "System dependencies: $INSTALLED_COUNT installed, $SKIPPED_COUNT already present, $FAILED_COUNT failed"

# Always exit 0 — a missing optional dep should not abort install/update.
# The feature using it surfaces the error at runtime if it's actually needed.
exit 0
