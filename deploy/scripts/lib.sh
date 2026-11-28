# Sourced by the maintenance scripts from their own folder (never run). Callers set DOJO_DIR first.

# THE lock for anything that moves the platform folder or the data (the installer takes it too). `mkdir`
# is atomic, and the lock holds its holder's pid: a lock whose holder is dead is broken, not obeyed.
LOCK_DIR="${DOJO_DIR:-$HOME/.dojo}/rollback.lock"
# A holder that EXISTS but belongs to another user ("Operation not permitted") is alive.
lock_holder_alive() {
    local out
    out="$(kill -0 "$1" 2>&1)" && return 0
    case "$out" in *"not permitted"*) return 0 ;; esac
    return 1
}
# Taking the lock, and taking over a dead holder's, are both atomic: the only deleter of a stale lock is the
# one run that wins `mkdir "$LOCK_DIR.takeover"`, and it re-reads the holder inside that exclusive section.
# A takeover marker a crashed run left behind goes after a minute, and the run that clears it tries the takeover.
take_lock() {
    # rollback.sh, which already holds the lock, names itself in DOJO_LOCK_HOLDER when it runs restore-db.sh.
    [ -n "${DOJO_LOCK_HOLDER:-}" ] && [ "$(cat "$LOCK_DIR/pid" 2>/dev/null)" = "$DOJO_LOCK_HOLDER" ] && return 0
    mkdir -p "$(dirname "$LOCK_DIR")" 2>/dev/null
    local holder age tk="$LOCK_DIR.takeover" got=1 try
    if mkdir "$LOCK_DIR" 2>/dev/null; then
        echo $$ > "$LOCK_DIR/pid"
        age=$(( $(date +%s) - $(stat -f %m "$tk" 2>/dev/null || date +%s) ))
        if [ -d "$tk" ] && [ "$age" -ge 60 ] && mv "$tk" "$tk.dead.$$" 2>/dev/null; then rm -rf "$tk.dead.$$"; fi
        return 0
    fi
    for try in 1 2; do
        holder="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
        if [ -n "$holder" ] && lock_holder_alive "$holder"; then return 1; fi
        age=$(( $(date +%s) - $(stat -f %m "$LOCK_DIR" 2>/dev/null || date +%s) ))
        if [ -z "$holder" ] && [ "$age" -lt 60 ]; then return 1; fi
        if ! mkdir "$tk" 2>/dev/null; then
            age=$(( $(date +%s) - $(stat -f %m "$tk" 2>/dev/null || date +%s) ))
            if [ "$age" -ge 60 ] && mv "$tk" "$tk.dead.$$" 2>/dev/null; then rm -rf "$tk.dead.$$"; continue; fi
            return 1
        fi
        holder="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
        age=$(( $(date +%s) - $(stat -f %m "$LOCK_DIR" 2>/dev/null || date +%s) ))
        if [ -d "$LOCK_DIR" ] && { { [ -n "$holder" ] && lock_holder_alive "$holder"; } || { [ -z "$holder" ] && [ "$age" -lt 60 ]; }; }; then
            rmdir "$tk" 2>/dev/null; return 1
        fi
        echo "   (Clearing a lock left by a process that is no longer running.)"
        rm -rf "$LOCK_DIR"
        if mkdir "$LOCK_DIR" 2>/dev/null; then echo $$ > "$LOCK_DIR/pid"; got=0; fi
        rmdir "$tk" 2>/dev/null
        return $got
    done
    return 1
}

# ONE RULE for "is this service up": launchd's own list, not the exit status of `launchctl load`. The list is
# captured first and read from a here-string, so a short-read `grep -q` never reads "missing" under pipefail.
service_loaded() {
    local listing
    listing="$(launchctl list 2>/dev/null)"
    grep -Eq "(^|[[:space:]])com\.dojo\.$1\$" <<<"$listing"
}

# The pid launchd lists for a running service, by the same exact name; empty when not loaded or not running.
service_pid() {
    local listing
    listing="$(launchctl list 2>/dev/null)"
    awk -v label="com.dojo.$1" '$3 == label && $1 != "-" { print $1 }' <<<"$listing"
}
