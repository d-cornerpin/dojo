#!/bin/bash

# ════════════════════════════════════════
# Agent D.O.J.O.: Uninstaller
# ════════════════════════════════════════

DOJO_DIR="$HOME/.dojo"
LAUNCH_DIR="$HOME/Library/LaunchAgents"
# Run from the package (lib.sh in scripts/) or from ~/.dojo/scripts (lib.sh beside it).
LIB_DIR="$(dirname "$0")"; [ -f "$LIB_DIR/scripts/lib.sh" ] && LIB_DIR="$LIB_DIR/scripts"
source "$LIB_DIR/lib.sh" && source "$LIB_DIR/install-steps.sh"

echo ""
echo "🥋 Agent D.O.J.O. Uninstaller"
echo ""
echo "This will:"
echo "  • Stop all DOJO services"
echo "  • Back up your data (database, uploaded files, the whole data folder, imported voice files, prompts, techniques, secrets, remembered browser sign-ins) to ~/dojo-backup-{timestamp}"
echo "  • Remove only the DOJO app from your system; nothing is removed unless every copy succeeded"
echo ""
read -p "Are you sure? (y/N) " -n 1 -r
echo
[[ ! $REPLY =~ ^[Yy]$ ]] && echo "Cancelled." && exit 0

echo ""

# Stop services
echo "🛑 Stopping services..."
launchctl unload "$LAUNCH_DIR/com.dojo.watchdog.plist" 2>/dev/null   # first: it starts a platform that is down
launchctl unload "$LAUNCH_DIR/com.dojo.platform.plist" 2>/dev/null
refuse_if_still_running || exit 1

# Backup data
backup_user_data || exit 1

# Remove launchd plists
echo "🗑  Removing system services..."
rm -f "$LAUNCH_DIR/com.dojo.platform.plist"
rm -f "$LAUNCH_DIR/com.dojo.watchdog.plist"

# Remove menu bar app
echo "🗑  Removing menu bar app..."
osascript -e 'tell application "DOJO" to quit' 2>/dev/null || true
sleep 1
rm -rf /Applications/DOJO.app
osascript -e 'tell application "System Events" to delete login item "DOJO"' 2>/dev/null || true

# Remove DOJO directory
echo "🗑  Removing DOJO files..."
rm -rf "$DOJO_DIR"

echo ""
echo "════════════════════════════════════════"
echo "  🥋 Agent D.O.J.O. uninstalled"
echo "════════════════════════════════════════"
echo ""
echo "  Your data was backed up to:"
echo "  $BACKUP_DIR"
echo ""
echo "  Left installed: the Homebrew packages node@22 and cloudflared (and cliclick from an older version), and Ollama."
echo ""
