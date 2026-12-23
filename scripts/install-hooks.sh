#!/bin/sh
# Installs the tracked hooks, with a copy of the names check, for every worktree of this clone.
# Run it once per clone and again when one of them changes; release.sh runs it too.
# Usage: sh scripts/install-hooks.sh [<file of values that may never be published>]
set -e
[ -z "$1" ] || [ -s "$1" ] || { echo "install-hooks: $1 is missing or empty" >&2; exit 1; }
[ -z "$1" ] || git config dojo.neverPublish "$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
cd "$(git rev-parse --show-toplevel)"
hooks=$(git rev-parse --git-path hooks)
mkdir -p "$hooks"
cp scripts/hooks/* deploy/checks/check-no-personal-names.mjs "$hooks/"
(cd "$hooks" && chmod +x pre-commit commit-msg pre-push)
echo "hooks installed in $hooks"
