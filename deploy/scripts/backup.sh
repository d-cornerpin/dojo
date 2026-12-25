#!/bin/bash

DOJO_DIR="$HOME/.dojo"
source "$(dirname "$0")/lib.sh" || exit 1
BACKUPS="$DOJO_DIR/backups"
BACKUP_DIR="$BACKUPS/$(date +%Y%m%d-%H%M%S)"

echo "🥋 Backing up DOJO data..."

if [ ! -f "$DOJO_DIR/data/dojo.db" ]; then
    echo "❌ No database found at $DOJO_DIR/data/dojo.db, so nothing was backed up."
    exit 1
fi

copy_failed=""
mkdir -p "$BACKUP_DIR" || copy_failed=" backup-folder"
save_core_data "$BACKUP_DIR"
if [ -n "$copy_failed" ]; then
    # Under another name it is never taken for a whole backup, here or by the clean-up below.
    mv "$BACKUP_DIR" "$BACKUP_DIR-incomplete" 2>/dev/null
    echo "❌ The backup is not complete. These could not be copied (is the disk full?):$copy_failed"
    echo "   What was saved is in $BACKUP_DIR-incomplete."
    exit 1
fi

# Keep the 10 newest backups this script made; any other folder in there is not its own.
ls "$BACKUPS" | grep -E '^[0-9]{8}-[0-9]{6}$' | sort -r | tail -n +11 | while read -r old; do
    rm -rf "${BACKUPS:?}/$old"
done

BACKUP_SIZE=$(du -sh "$BACKUP_DIR" | cut -f1)
echo "✅ Backup complete: $BACKUP_DIR ($BACKUP_SIZE)"
