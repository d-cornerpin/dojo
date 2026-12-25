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

# THE answer to "is a Dojo running": the first sign found, in words; nothing when there is none. Several
# reads, because each can be blind: launchd does not know a server started by hand, `lsof` may not see
# another process's sockets, and a wedged server holds the port without answering health.
live_reason() {
    local port="${DOJO_PORT:-3001}"
    if service_loaded platform; then
        echo "the Dojo platform service is loaded in launchd"
    elif lsof -nP -iTCP:"$port" 2>/dev/null | grep -q LISTEN; then
        echo "something is already listening on port $port"
    elif command -v nc >/dev/null 2>&1 && nc -z -G 1 -w 1 127.0.0.1 "$port" >/dev/null 2>&1; then
        echo "something accepted a connection on port $port"
    elif curl -s -m 2 -o /dev/null "http://127.0.0.1:$port/api/health" 2>/dev/null; then
        echo "a Dojo server answered on port $port"
    fi
}
# The same, once a server just told to stop has had $1 seconds to go.
live_reason_after() {
    local why waited=0
    why="$(live_reason)"
    while [ -n "$why" ] && [ "$waited" -lt "$1" ]; do sleep 1; waited=$((waited + 1)); why="$(live_reason)"; done
    echo "$why"
}

# THE one saver of the database, the keys, the prompts and the techniques: into folder $1. Every step's exit
# status counts (a copy cut short by a full disk leaves a non-empty, broken file) and the saved database must
# pass a check. What could not be saved is added to `copy_failed`.
save_core_data() {
    local db="$DOJO_DIR/data/dojo.db" to="$1" ok ext item sides=""
    if [ -f "$db" ]; then
        ok=1
        if ! { command -v sqlite3 >/dev/null 2>&1 && sqlite3 "$db" ".backup '$to/dojo.db'" 2>/dev/null; }; then
            # No sqlite3, or it failed: the database file and its side files, as they are.
            sides=1
            rm -f "$to/dojo.db"
            for ext in "" -wal -shm; do
                [ -n "$ext" ] && [ ! -e "$db$ext" ] && continue
                cp "$db$ext" "$to/" 2>/dev/null || ok=0
            done
            [ "$(stat -f %z "$to/dojo.db" 2>/dev/null)" = "$(stat -f %z "$db")" ] || ok=0
        fi
        [ -s "$to/dojo.db" ] || ok=0
        if [ "$ok" = 1 ] && command -v sqlite3 >/dev/null 2>&1; then
            [ "$(sqlite3 "$to/dojo.db" 'PRAGMA quick_check' 2>/dev/null | head -1)" = "ok" ] || ok=0
            [ -n "$sides" ] || rm -f "$to/dojo.db-wal" "$to/dojo.db-shm"   # empty ones the check itself made
        fi
        [ "$ok" = 1 ] || copy_failed="$copy_failed dojo.db"
    fi
    for item in secrets.yaml prompts techniques; do
        [ -e "$DOJO_DIR/$item" ] || continue
        cp -R "$DOJO_DIR/$item" "$to/" 2>/dev/null || copy_failed="$copy_failed $item"
    done
}
