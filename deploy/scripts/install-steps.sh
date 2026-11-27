# Sourced by install.sh and uninstall.sh (never run), after lib.sh: the steps their tests call directly.
# install_watchdog reads DOJO_DIR and SCRIPT_DIR; backup_user_data reads DOJO_DIR and LAUNCH_DIR.

# What to tell the person when the watchdog step fails. On a FIRST install nothing is loaded, so
# "not started" is true. On a reinstall the earlier services are still loaded and the new platform
# is already switched in, so say what is installed and what is still running.
say_watchdog_stop_state() {
    if service_loaded platform; then
        echo "   The new platform is installed, but the watchdog could not be updated. The old watchdog is still in place and the Dojo that was already running is still running (it has not been restarted)."
    else
        echo "   Dojo was not started."
    fi
}
# The new watchdog is STAGED beside the installed one (copy, version stamp, dependencies), and only
# when all of that succeeded is it switched in by two renames. On any failure the installed
# watchdog is untouched and still works; the staging folder is removed.
install_watchdog() {
    local WD_STAGE="$DOJO_DIR/watchdog.staging-$$" WD_OLD="$DOJO_DIR/watchdog.old-$$" wd_prev
    rm -rf "$DOJO_DIR"/watchdog.staging-* 2>/dev/null   # left by an installer that was cut off
    # An installer killed between the two renames below leaves NO watchdog, only watchdog.old-<pid>.
    # Put the newest one back before anything else, so a working watchdog is in place even if this run
    # stops later; with a watchdog in place, the old folders are stale and go.
    if [[ ! -d "$DOJO_DIR/watchdog" ]]; then
        wd_prev="$(ls -dt "$DOJO_DIR"/watchdog.old-* 2>/dev/null | head -1)"
        [[ -n "$wd_prev" ]] && mv "$wd_prev" "$DOJO_DIR/watchdog"
    fi
    [[ -d "$DOJO_DIR/watchdog" ]] && rm -rf "$DOJO_DIR"/watchdog.old-* 2>/dev/null
    if [[ -d "$SCRIPT_DIR/watchdog" ]]; then
        rm -rf "$WD_STAGE"
        if ! rsync -a "$SCRIPT_DIR/watchdog/" "$WD_STAGE/"; then
            rm -rf "$WD_STAGE"
            echo "❌ The watchdog (the part that repairs Dojo if an update goes wrong) could not be copied into $DOJO_DIR."
            say_watchdog_stop_state
            echo "   Check that the disk is not full, then run the installer again."
            return 1
        fi
        # Stamp the watchdog version marker (ships inside platform/watchdog-dist) beside the
        # installed watchdog so the platform's boot-time self-refresh sees a fresh install as
        # already up-to-date and does not needlessly re-copy + kickstart on the first boot.
        if [[ -f "$SCRIPT_DIR/platform/watchdog-dist/watchdog.version" ]]; then
            cp "$SCRIPT_DIR/platform/watchdog-dist/watchdog.version" "$WD_STAGE/watchdog.version"
        fi
        # Watchdog deps (the platform's were installed and checked above, before the switch)
        if [[ -f "$WD_STAGE/package.json" ]]; then
            if ! ( cd "$WD_STAGE" && { npm ci --production 2>/dev/null || npm install --production; } ); then
                rm -rf "$WD_STAGE"
                echo "❌ The watchdog's supporting files could not be installed (the reason is above)."
                echo "   The watchdog repairs Dojo if an update goes wrong, so the install is stopped."
                say_watchdog_stop_state
                echo "   Check your internet connection and the disk space, then run the installer again."
                return 1
            fi
        fi
        # Switch in: old aside, new in, old removed. A failed second rename puts the old one back.
        if [[ -d "$DOJO_DIR/watchdog" ]] && ! mv "$DOJO_DIR/watchdog" "$WD_OLD"; then
            rm -rf "$WD_STAGE"
            echo "❌ The new watchdog could not be switched in."
            say_watchdog_stop_state
            return 1
        fi
        if ! mv "$WD_STAGE" "$DOJO_DIR/watchdog"; then
            [[ -d "$WD_OLD" ]] && mv "$WD_OLD" "$DOJO_DIR/watchdog"
            rm -rf "$WD_STAGE"
            echo "❌ The new watchdog could not be switched in."
            say_watchdog_stop_state
            return 1
        fi
        rm -rf "$WD_OLD"
    fi
}

# A refusal must leave the box running: the services were stopped above, so every "nothing was
# removed" exit starts both again first and says so.
# "Up" is decided by launchd's own list (service_loaded, lib.sh), not by the exit status of `launchctl load`.
restart_services() {
  local svc down=""
  for svc in platform watchdog; do
    launchctl load "$LAUNCH_DIR/com.dojo.$svc.plist" 2>/dev/null
  done
  # Final round (owner rule: the Dojo does the work): a service that did not load is started with Dojo's own start
  # script before anything is said; only what is still down after that is reported, as a fact.
  if { ! service_loaded platform || ! service_loaded watchdog; } && [ -f "$DOJO_DIR/scripts/start.sh" ]; then
    bash "$DOJO_DIR/scripts/start.sh" >/dev/null 2>&1 || true
  fi
  for svc in platform watchdog; do
    service_loaded "$svc" || down="${down:+$down and }the $svc"
  done
  if [ -n "$down" ]; then
    echo "   Nothing was changed, but $down did not start."
  else
    echo "   Dojo has been started again; nothing was changed."
  fi
}
# Sets BACKUP_DIR (the caller names it at the end) and copies every piece of the person's data into it.
backup_user_data() {
  BACKUP_DIR="$HOME/dojo-backup-$(date +%Y%m%d-%H%M%S)"
  echo "💾 Backing up data to $BACKUP_DIR..."
  copy_failed=""
  mkdir -p "$BACKUP_DIR" || copy_failed="$copy_failed backup-folder"
  if [ -f "$DOJO_DIR/data/dojo.db" ]; then
    # Every step's exit status counts: a copy cut short by a full disk leaves a non-empty, broken
    # file, so "the file exists" proves nothing. The saved database must also pass a check.
    db_ok=0
    if command -v sqlite3 >/dev/null 2>&1 && sqlite3 "$DOJO_DIR/data/dojo.db" ".backup '$BACKUP_DIR/dojo.db'" 2>/dev/null; then
      db_ok=1
    else
      rm -f "$BACKUP_DIR/dojo.db"
      if cp "$DOJO_DIR/data/dojo.db" "$BACKUP_DIR/" 2>/dev/null; then
        db_ok=1
        for ext in -wal -shm; do
          if [ -e "$DOJO_DIR/data/dojo.db$ext" ]; then
            cp "$DOJO_DIR/data/dojo.db$ext" "$BACKUP_DIR/" 2>/dev/null || db_ok=0
          fi
        done
        [ "$(wc -c < "$BACKUP_DIR/dojo.db" 2>/dev/null | tr -d ' ')" = "$(wc -c < "$DOJO_DIR/data/dojo.db" | tr -d ' ')" ] || db_ok=0
      fi
    fi
    if [ "$db_ok" = 1 ] && [ ! -s "$BACKUP_DIR/dojo.db" ]; then db_ok=0; fi
    if [ "$db_ok" = 1 ] && command -v sqlite3 >/dev/null 2>&1; then
      [ "$(sqlite3 "$BACKUP_DIR/dojo.db" 'PRAGMA quick_check' 2>/dev/null | head -1)" = "ok" ] || db_ok=0
    fi
    [ "$db_ok" = 1 ] || copy_failed="$copy_failed dojo.db"
  fi
  for item in secrets.yaml prompts techniques; do
    if [ -e "$DOJO_DIR/$item" ]; then
      cp -R "$DOJO_DIR/$item" "$BACKUP_DIR/" 2>/dev/null || copy_failed="$copy_failed $item"
    fi
  done

  # Everything else the person made lives under ~/.dojo too (uploads, the rest of data/, memory files,
  # custom voice imports, loose technique scripts, ...). Copy every top-level entry except app code
  # the installer puts back (platform, update backups and set-aside builds, watchdog, scripts, bin,
  # logs, the icon, the lock; the same program entries as PROGRAM_ITEMS in migration/fs-copy.ts) and what
  # was saved above. A folder this list does not know about is copied, never skipped. If ANY copy fails,
  # nothing is removed.
  for entry in "$DOJO_DIR"/* "$DOJO_DIR"/.[!.]*; do
    [ -e "$entry" ] || continue
    name="$(basename "$entry")"
    case "$name" in
      platform|platform.backup-*|platform.failed-*|platform.partial-*|platform.staging*|watchdog|watchdog.staging-*|watchdog.old-*|scripts|bin|logs|dojologo.pdf|rollback.lock|rollback.lock.*|secrets.yaml|prompts|techniques|.DS_Store) continue ;;
      data)
        mkdir -p "$BACKUP_DIR/data" || { copy_failed="$copy_failed data"; continue; }
        for f in "$entry"/* "$entry"/.[!.]*; do
          [ -e "$f" ] || continue
          case "$(basename "$f")" in dojo.db|dojo.db-wal|dojo.db-shm|.DS_Store) continue ;; esac
          cp -R "$f" "$BACKUP_DIR/data/" 2>/dev/null || copy_failed="$copy_failed data/$(basename "$f")"
        done ;;
      voice)
        # Everything the person imported or made; only the downloaded models (they come back on first use) are left out.
        mkdir -p "$BACKUP_DIR/voice" || { copy_failed="$copy_failed voice"; continue; }
        for f in "$entry"/* "$entry"/.[!.]*; do
          [ -e "$f" ] || continue
          case "$(basename "$f")" in models|.DS_Store) continue ;; esac
          cp -R "$f" "$BACKUP_DIR/voice/" 2>/dev/null || copy_failed="$copy_failed voice/$(basename "$f")"
        done ;;
      *)
        cp -R "$entry" "$BACKUP_DIR/" 2>/dev/null || copy_failed="$copy_failed $name" ;;
    esac
  done
  if [ -n "$copy_failed" ]; then
    echo "❌ These parts of your data could not be copied to $BACKUP_DIR, so nothing was removed:$copy_failed"
    echo "   Free some disk space or fix the folder's permissions, then run the uninstaller again."
    restart_services
    return 1
  fi
}
