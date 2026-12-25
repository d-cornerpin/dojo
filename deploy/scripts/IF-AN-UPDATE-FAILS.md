# If an update goes wrong

**This page lives on your Mac at `~/.dojo/scripts/IF-AN-UPDATE-FAILS.md`.** Every step on
it has been run and checked; none of it is advice.

Open Terminal (⌘-Space, type "Terminal") and paste the lines in the grey boxes.

---

## First: what kind of wrong is it?

**Dojo starts, but something looks broken or wrong.** → Go to **Situation B**.

**Dojo will not start at all**, the dashboard will not load, the menu bar says the
server is down. → Start at **Situation A**.

---

## Situation A: Dojo will not start

### A1. Put the previous version of the app back

```
bash ~/.dojo/scripts/rollback.sh
```

This puts the version you were on before the update back, keeps the broken one aside so
it can be looked at, and restarts everything. Wait a minute, then try the dashboard
again.

**If the update changed your data, this puts your data back too**, to the copy taken just
before the update, after asking you once. The newer data is not deleted: it is kept as
`~/.dojo/data/backups/dojo-replaced-<the-date>.db`. If there is no copy from before the
update, it changes nothing and says so (see "What if there is no backup?" below).

### If the watchdog said Dojo's program folder was missing

That means an update, a reinstall or a rollback was cut off at the moment it switched
versions. The watchdog repairs it by itself within a couple of minutes. To do it by hand:

```
bash ~/.dojo/scripts/rollback.sh --heal
```

This finishes the update if it had been fully prepared, and otherwise puts the previous
version back. If the program folder is already in place, it does nothing at all.

### A2. If it still will not start

You may have hit a safety stop. Dojo refuses to change your data when it could not
save a backup first, and an older Dojo refuses data a newer one changed. Look for the
reason:

```
tail -30 ~/.dojo/logs/platform.stderr.log
```

If it says a change **is one this version of Dojo does not have**, run A1.

If you see a message about **not enough free disk space**, that is the whole problem.
Free up the amount it names (empty the Trash, delete some large files) and start Dojo:

```
bash ~/.dojo/scripts/start.sh
```

It will make the backup itself and carry on. Nothing has been damaged, Dojo stopped
*before* changing anything, on purpose.

If you would rather go ahead **without** a backup, and accept that you will not be able
to go back afterwards:

```
touch ~/.dojo/data/allow-migration-without-backup
bash ~/.dojo/scripts/start.sh
```

That permission is used once and then forgotten, so the next update is protected again.

---

## Situation B: Dojo runs, but your information looks wrong

This is where you put your **data** back to how it was before the update.

### B1. See what you can go back to

```
bash ~/.dojo/scripts/restore-db.sh
```

You will get a list like this:

```
  2026-08-06 13:37   262 MB   chain 151 (up to 148_drop_messages_conv_key.sql)
      /Users/you/.dojo/data/backups/dojo-pre-151-of-160-2026-08-06T20-37-31.db
```

The date is when the copy was made, normally moments before the update changed
anything. The two numbers in the file name say how far along Dojo's list of data
changes your data was when the copy was taken (151 of 160). The number after the word
**chain** says it from inside the copy: a lower number is an older shape of your information.

**If the list is empty**, there is no saved copy to go back to. Open Dojo → Settings →
Update; the panel there says whether the last update saved one and, if not, why. Skip to
"What if there is no backup?" at the bottom.

### B2. Stop Dojo

```
bash ~/.dojo/scripts/stop.sh
```

This step is not optional. The restore refuses to run while Dojo is running, because
replacing the file underneath a running Dojo would damage it.

### B3. Put your data back

```
bash ~/.dojo/scripts/restore-db.sh --latest
```

`--latest` takes the newest copy Dojo made by itself before an update (`dojo-pre-...`), never
one made with `backup.sh`. To use any other copy, give its path from B1 instead:
`restore-db.sh --from <path>`.
If Dojo tried the update more than once, or another update came after it, the newest copy may
already hold the damage: take the one dated just before the bad update and give it with `--from`.

It will show you what it is about to use (check the date), ask you to type `yes`, and then:

- copy your **current** data aside first, so this is undoable,
- check the backup is sound **before** replacing anything,
- put it in place,
- check the result, and put your current data back if the result does not check out.

Then it prints exactly what it did, including where your current data was kept.

### B4. Start Dojo

```
bash ~/.dojo/scripts/start.sh
```

Give it a minute and open the dashboard.

### B5. If you also went back to an older version of the app

If you did Situation A as well, you are now running an older app on older data, which is
the pair they were designed for. Nothing more to do.

If you are running the **newer** app on **older** data, it will simply re-apply the
update to your data the next time it starts, and you will be back where you were. To
stay on the older data, put the older app back too:

```
bash ~/.dojo/scripts/rollback.sh
```

If you go back to the older **3.3.3** app, the logs under `~/.dojo/logs/` may show one line at every start that says `MIGRATION DIVERGENCE 129b`. That line is expected after going back from a newer version, and it is harmless. Nothing needs doing: your information is fine. The line stops by itself once you are on the newer version again.

---

## What you get back, and what you don't

Restoring replaces Dojo's whole database with the copy. **Everything that changed in it
after the copy was made is undone**: messages, tasks and memories, agents you added or
changed, settings saved in it, and accounts connected since then (connect those again).

Your files on the Mac are not touched, and neither are your keys in `~/.dojo/secrets.yaml`.

---

## What if there is no backup?

Then the update ran without saving one, which Dojo now refuses to do unless it is told
to, but an older version could. Your options:

1. **`bash ~/.dojo/scripts/rollback.sh`** will not put the old app over data the update
   changed: it stops, changes nothing and says so. If the update did not change your
   data, it puts the old app back as usual.
2. **Check the other place backups live.** If you have ever run
   `~/.dojo/scripts/backup.sh`, there are copies under `~/.dojo/backups/`, and
   `restore-db.sh` lists those too (restore one with `--from <path>`).
3. If neither helps, stop and ask for help before changing anything else. Your data is
   still there; nothing in this document deletes it.

---

## Undoing a restore

Every restore keeps your previous data. The last line of the restore's output names the
file. To go back to it:

```
bash ~/.dojo/scripts/stop.sh
bash ~/.dojo/scripts/restore-db.sh --from ~/.dojo/data/backups/dojo-replaced-<the-date>.db
bash ~/.dojo/scripts/start.sh
```

---

## When to call it good

You are done when all three are true:

1. The dashboard loads at <http://localhost:3001>.
2. `bash ~/.dojo/scripts/status.sh` shows **API ✅ Healthy** with your agents counted,
   and a **Database** size that looks like your real database, hundreds of megabytes,
   not a few hundred KB. (A small database means an empty one was restored.)
3. Your agents and your recent conversations are there when you open the dashboard.

If all three hold, stop. There is nothing else to do.
