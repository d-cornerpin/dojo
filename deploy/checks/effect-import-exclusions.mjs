// ════════════════════════════════════════════════════════════════════════════
// THE `no-restricted-imports` EXCLUSION LIST.
//
// The rule is `error` over `packages/server/src` and every file below is the
// exception, BY NAME and WITH ITS REASON. It is a list and never a directory
// heuristic: nearly the whole tree is reachable in the import graph from the
// toolbox, so a computed set would exclude nearly everything or nothing. The
// question for each file is: does its fs/proc call act on a resource an AGENT
// can influence, in a context a dispatch opened? That is a reading, so it is
// written down.
//
// THE CLASSES
//   carrying-machinery   the layer everything else is funnelled INTO: it performs
//                        the I/O behind the per-call capability.
//   agent-triggered      a tool call can make the code run, but every path and
//                        command is a PLATFORM LITERAL the agent cannot influence.
//   platform-internal    no tool path at all: boot, the database, migration,
//                        logging, the dashboard's own HTTP routes, installers.
//   honest-label         agent-influenced resource, platform-timed execution:
//                        authorized when the agent asked, not re-checked when the
//                        platform acts. EVERY entry states its own RESIDUAL.
//   named-exclusion      converting was tried and refused, with its reason here.
//
// Never move a site between classes to make the count fall, and never route
// platform-internal work through agent-facing brokers.
// ════════════════════════════════════════════════════════════════════════════

/**
 * @typedef {{ file: string, klass: 'carrying-machinery'|'agent-triggered'|'platform-internal'|'honest-label'|'named-exclusion', why: string, residual?: string }} EffectImportExclusion
 */

/** @type {readonly EffectImportExclusion[]} */
export const EFFECT_IMPORT_EXCLUSIONS = [
  {
    file: 'services/chromium.ts',
    klass: 'platform-internal',
    why: 'Only resolves the installed Playwright cache, runs its own fixed dependency installer and retires orphaned browser processes for this home. No tool-supplied command or path.',
  },
  {
    file: 'agent/browser/profiles.ts',
    klass: 'platform-internal',
    why: 'Browser sign-ins have a dashboard-only selection and sealed state. The browser writes only within that store, never to an agent-supplied location.',
  },
  {
    file: 'services/activity.ts',
    klass: 'platform-internal',
    why: 'Only asks the size and the presence of files a stored message names, for the dashboard\'s own Activity routes. No tool path reaches it, and nothing is read or written.',
  },
  // ── THE CARRYING MACHINERY: the layer the surface is funnelled INTO ──────
  {
    file: 'agent/effects/fs.ts',
    klass: 'carrying-machinery',
    why: 'the fs half of the facade: it PERFORMS the filesystem work, and only on a resource the per-call capability the gate loop minted already names. This import is the point of the layer, not an exception to it.',
  },
  {
    file: 'agent/effects/proc.ts',
    klass: 'carrying-machinery',
    why: 'the proc half of the facade: the ONE place the platform spawns for an agent, buffered (execFile) and streaming (spawn), both behind the same capability. Asserted to be the only holder of node:child_process under agent/effects.',
  },
  {
    file: 'agent/effects/transcode.ts',
    klass: 'carrying-machinery',
    why: 'the temp-WORKSPACE carry of transcribe_audio: ffmpeg\'s output and a downloaded recording. Its fs reach is private folders in os.tmpdir() under platform-generated names that no scope template can name (made, removed, and swept at start by this home\'s own prefix), so they are this layer\'s own implementation detail and the tool declares the PROGRAM instead.',
  },
  {
    file: 'agent/path-resolve.ts',
    klass: 'carrying-machinery',
    why: 'what the facade resolves paths WITH: agent/effects/fs.ts and agent/effects/scopes.ts both import it, so it runs BEFORE the capability exists. Converting it is a cycle and a contradiction at once: asking for authorization with the resolution that authorization is expressed in.',
  },
  {
    file: 'services/attachment-resolve.ts',
    klass: 'carrying-machinery',
    why: 'the attachment resolution point: the gate loop resolves an attachment id to its recorded path BEFORE it mints the capability, with the same reader the handler uses. Same structural reason as path-resolve.ts; it was split out of transcription.ts so the executor need not pull the STT engines into every dispatch.',
  },

  // ── AGENT-TRIGGERED, PLATFORM-NAMED
  {
    file: 'gateway/routes/update.ts',
    klass: 'agent-triggered',
    why: 'the self-update route: every path is the running install and the downloaded artifact, both named by the platform. An agent can ask for an update; it cannot say what gets written.',
  },
  {
    file: 'update/disk-preflight.ts',
    klass: 'agent-triggered',
    why: 'the update\'s disk-space pre-flight. Same class and same reasoning as gateway/routes/update.ts, which is its only caller: an agent can ask for an update, and this measures whether there is room for one. It is READ-ONLY: statfs on the data directory, statSync on the database and a walk of the installed platform tree, and every path is a platform literal (~/.dojo/data/dojo.db, ~/.dojo/platform) or is derived from it. The two parameters that can name a different path exist so a constrained-volume rehearsal and the unit suite can point it at a body of a known size; no agent-facing surface passes them. It writes nothing.',
  },
  {
    file: 'update/copy-tree.ts',
    klass: 'agent-triggered',
    why: 'the dependency-tree copy, split out of update/install-tree.ts (same class, same reasoning): it runs `cp` on the live node_modules and the staged tree, both platform paths derived from ~/.dojo/platform. No argument an agent supplies forms a path or a command.',
  },
  {
    file: 'update/leftovers.ts',
    klass: 'agent-triggered',
    why: 'the boot sweep of what a killed update left behind, split out of gateway/routes/update.ts (same class, same reasoning): it lists ~/.dojo and removes platform.staging-* work dirs of dead installers and update-state.json temp files of dead writers. Every name is a platform pattern; nothing an agent supplies is read.',
  },
  {
    file: 'update/install-tree.ts',
    klass: 'agent-triggered',
    why: 'the ONE platform installer, which the self-update and rollback routes and deploy/install.sh all call. Same class and reasoning as gateway/routes/update.ts, out of which it was moved: an agent can ask for an update, and every path here is a platform literal (~/.dojo/platform, its platform.backup-*/platform.staging-* siblings, the rollback.lock) or the release the platform downloaded. It clones dependencies, runs npm in the staged tree, loads the database module as a check, and renames trees. No argument an agent supplies forms a path or a command.',
  },
  {
    file: 'update-state.ts',
    klass: 'agent-triggered',
    why: 'the update state file, a fixed platform path. No argument reaches it.',
  },
  {
    file: 'prompt/agent-rename.ts',
    klass: 'agent-triggered',
    why: 'The one rename door. It re-fills the STORED souls after a display name changes, and the file set is not an argument: it is `readdirSync(~/.dojo/prompts)` filtered to `SOUL.md` and `*-SOUL.md`, the same directory and the same naming rule `prompt/assembler.ts` already holds a platform-internal exclusion for (it is that file\'s `writeSoulFile` one layer up, and `update_agent` could already reach that through `writeAgentPromptSurface`). An agent CAN trigger it: `update_agent` renames a sub-agent, but the only thing an agent supplies is the new display NAME, which becomes file CONTENT through a word-boundary replacement of the old name. No argument forms a path, no path is joined from input, and no file outside the prompts directory is opened. Routing it through the facade would record an agent-facing fs site whose resource is a fixed platform directory, which is the thing the classification exists to stop being blurred.',
    residual: 'the stored soul an agent-triggered rename rewrites is a platform file, not a resource the agent named. The write is gate-DECIDED at the rename door and not facade-carried.',
  },
  {
    file: 'update/artifact-integrity.ts',
    klass: 'agent-triggered',
    why: 'streams the downloaded update artifact through sha256 before anything is rsynced over the running install. The path is the platform\'s own download location; routing it through an agent-facing broker would record an agent-facing fs site that does not exist.',
  },
  {
    file: 'services/watchdog-refresh.ts',
    klass: 'agent-triggered',
    why: 'refreshes the watchdog bundle at a platform-literal path. Triggerable, never addressable.',
  },
  {
    file: 'services/tunnel.ts',
    klass: 'agent-triggered',
    why: 'the Cloudflare tunnel pidfile and its binary, both platform literals.',
  },
  {
    file: 'services/resource-monitor.ts',
    klass: 'agent-triggered',
    why: 'reads the platform\'s own resource counters from fixed paths.',
  },
  {
    file: 'vault/first-run-profile.ts',
    klass: 'agent-triggered',
    why: 'reads the owner\'s profile, one file at a path the platform names, once after setup.',
  },
  {
    file: 'voice/model-manager.ts',
    klass: 'agent-triggered',
    why: 'downloads and manages local STT/TTS model files under the platform model directory. The model NAME comes from a fixed catalogue, never from tool arguments.',
  },
  {
    file: 'voice/stt-service.ts',
    klass: 'agent-triggered',
    why: 'runs the local whisper/moonshine engines on the platform\'s own model files and its own scratch paths. transcribe_audio reaches it, and what it passes is a BUFFER, never a path.',
  },
  {
    file: 'voice/tts-service.ts',
    klass: 'agent-triggered',
    why: 'runs the local voice program and macOS\'s `say`, both at fixed paths. Previews, calls and spoken replies reach it; the words go in on standard input, never through a shell or as an argument, and `say` writes to a scratch folder of its own.',
  },
  {
    file: 'report/bundle.ts',
    klass: 'agent-triggered',
    why: 'The local evidence bundle at `~/.dojo/reports/<id>/bundle.json`, the receipts convention. `dojo_report` makes it run, and NOT ONE BYTE OF THE DESTINATION COMES FROM THE AGENT: the directory is a platform literal, `<id>` is the uuid `report/store.ts` minted, and both path segments are refused unless they match `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$` (plus one extension for a file name): a regex that cannot express `..` or a separator, so a traversal is not a thing this module can be talked into. The CONTENT is agent-adjacent and is handled where content is handled: the whole document goes through `redactHandedCredentials` before it touches the disk, and a document over `REPORT_BUNDLE_MAX_BYTES` is replaced by a truncation marker rather than written as a prefix. Routing it through `agent/effects/fs.ts` was refused: the capability would name a path the agent never chose, recording an agent-facing fs site that does not exist.',
  },

  {
    file: 'update/menu-bar-app.ts',
    klass: 'agent-triggered',
    why: 'replaces the installed menu bar app with the one the update carries. Both paths and every program are platform literals.',
  },
  {
    file: 'agent/surface/picture.ts',
    klass: 'agent-triggered',
    why: 'reads, then deletes, the one screen picture that `agent/screen-picture.ts` just made in its temp folder.',
  },
  {
    file: 'agent/mac/helper.ts',
    klass: 'agent-triggered',
    why: 'starts the one program the Dojo ships for Mac windows, at a platform path and with no arguments. What an agent asks goes to it as data on its input, and its Stop cancels the act.',
  },
  {
    file: 'agent/screen-picture.ts',
    klass: 'agent-triggered',
    why: 'the screen picture, written to a temp folder under a platform-made name.',
  },

  // ── PLATFORM-INTERNAL: no tool path at all
  { file: 'index.ts', klass: 'platform-internal', why: 'boot. It runs once before any agent exists.' },
  { file: 'logger.ts', klass: 'platform-internal', why: 'the log sink itself, at a platform path. Everything imports it, which is exactly why a graph walk cannot classify this tree.' },
  { file: 'log-rotation.ts', klass: 'platform-internal', why: 'the log sink\'s rotation, split out of logger.ts so the keep policy and its two guards could be stated and tested. Same file, same platform path, same reach as logger.ts: it is handed the live log path by logger.ts and touches only that file and its one backup.' },
  { file: 'config/loader.ts', klass: 'platform-internal', why: 'the platform config and secrets files, read at their own fixed paths.' },
  { file: 'db/connection.ts', klass: 'platform-internal', why: 'opens the platform database. One writer, one path, no argument.' },
  { file: 'db/migrations.ts', klass: 'platform-internal', why: 'the pre-migration online backup and the migration chain, both on the database\'s own path.' },
  { file: 'db/migration-backup.ts', klass: 'platform-internal', why: 'the pre-migration restore point, taken at boot on the database\'s OWN path (db.name) and written to the backups directory beside it. Nothing an agent can reach runs at that moment: this is called from runMigrations, before the port binds. The one path it touches that is not derived from the connection is the override FILE it checks and consumes in the same directory, which is the point of it -- it has to be readable on a box whose server will not start.' },
  { file: 'gateway/server.ts', klass: 'platform-internal', why: 'the HTTP server\'s own static serving, from platform directories.' },
  { file: 'gateway/routes/files.ts', klass: 'platform-internal', why: 'the dashboard\'s Files list: it checks that each file in the platform\'s own registry still exists. No tool dispatches it.' },
  { file: 'gateway/routes/identity.ts', klass: 'platform-internal', why: 'the dashboard\'s identity route: the operator reads and writes the prompt files in the platform prompts folder. No tool dispatches it.' },
  { file: 'credentials/mac-password.ts', klass: 'platform-internal', why: 'asks whether this Mac\'s sudo takes the password typed in the dashboard\'s credential form: a fixed program, the password on standard input. Only gateway/routes/credentials.ts calls it.' },
  { file: 'services/imessage-health.ts', klass: 'platform-internal', why: 'opens the Messages database at its fixed path to see whether it can be read.' },
  { file: 'gateway/routes/migration.ts', klass: 'platform-internal', why: 'the dashboard\'s migration import/export route; the operator drives it from the UI, no tool dispatches it.' },
  { file: 'gateway/routes/services.ts', klass: 'platform-internal', why: 'the dashboard\'s own service-control route: an HTTP handler starting, stopping and inspecting platform services at platform-named paths, driven by the operator. No tool dispatches it.' },
  { file: 'gateway/routes/setup-deps.ts', klass: 'platform-internal', why: 'the dependency installer the setup UI runs.' },
  { file: 'services/ollama-host.ts', klass: 'platform-internal', why: 'the fixed-argument Mac commands (lsof, pgrep, launchctl, open, brew, sw_vers, ollama serve) the one Ollama upkeep (services/ollama-upkeep.ts) runs from setup, a start, Repair and the health check; no tool dispatches it, and a test run reaches no real command.' },
  { file: 'gateway/routes/automation-probe.ts', klass: 'platform-internal', why: 'the setup UI\'s Automation permission check, factored out of gateway/routes/setup-deps.ts, the entry directly above, same class and same reasoning. It spawns ONE process: /usr/bin/osascript by absolute path, with no shell, carrying a module-constant AppleScript (`tell application "Messages" to get name`) that nothing is interpolated into. There is no parameter, agent-facing or otherwise, that can name a different program or a different script, and the expression is a read of a read-only property, so it cannot write anything even in the app it drives. Reached only by GET /api/setup/permissions/check, the dashboard\'s own permissions screen; no tool dispatches it.' },
  { file: 'gateway/routes/techniques.ts', klass: 'platform-internal', why: 'the dashboard technique upload route: the operator uploads a package over HTTP and this route unpacks it. It is the ONE production importer of techniques/share-import.ts.' },
  { file: 'gateway/routes/upload.ts', klass: 'platform-internal', why: 'the dashboard\'s file upload/download route: the USER\'s uploads, over HTTP, not a tool call.' },
  { file: 'agent/v2/receipt.ts', klass: 'platform-internal', why: 'the engine\'s own receipt sink at a platform path.' },
  { file: 'prompt/assembler.ts', klass: 'platform-internal', why: 'reads the platform\'s own prompt-fragment files from the install tree.' },
  { file: 'prompt/user-profile.ts', klass: 'platform-internal', why: 'the ONE source of truth for `~/.dojo/prompts/USER.md`, split out of prompt/assembler.ts above, which is on this list for the same reason and was doing this work inline before. NOT ONE BYTE OF THE PATH COMES FROM AN AGENT: `userProfilePath()` is `homeDir()` joined with three platform literals, there is no parameter in it, and the only argument any writer takes is the profile TEXT. Its readers are the assembler slot and the two dashboard routes (the Settings edit door and the OOBE form); no tool reaches it, and nothing an agent says can name a different file. Routing it through `agent/effects/fs.ts` was refused: the capability would record an agent-facing fs site that does not exist.' },
  { file: 'providers/anthropic-sdk-auth.ts', klass: 'platform-internal', why: 'runs the provider CLI\'s own auth helper; no argument comes from a tool.' },
  { file: 'healer/healer-agent.ts', klass: 'platform-internal', why: 'the healer\'s own log and report files, at platform paths.' },
  { file: 'techniques/share-disk.ts', klass: 'platform-internal', why: 'the disk work of the technique package export and import (walk and read a technique folder, unpack a package, make and remove the folder an import made). Its only importers are techniques/share-import.ts and techniques/share-export.ts, both reached only from gateway/routes/techniques.ts, the dashboard route; no tool dispatches it.' },
  { file: 'boot-stamp.ts', klass: 'platform-internal', why: 'the boot-time LOADED-CODE stamp: written once at boot before any agent exists, exactly the index-generator shape; node:fs writes the stamp beside the DB, node:child_process reads only this process\'s own start facts. The kit probe READS the stamp; nothing agent-reachable imports this module (the wiring walk holds the edge).' },
  { file: 'tools/index-generator.ts', klass: 'platform-internal', why: 'the boot-time tool-doc GENERATOR: its one production caller is the boot step in index.ts, before any agent exists. The dispatch-time READER left for tools/tool-doc-read.ts, which holds no restricted import.' },
  { file: 'services/keep-awake.ts', klass: 'platform-internal', why: 'the boot starts /usr/bin/caffeinate once, with fixed arguments and the server\'s own pid; no tool reaches it.' },
  { file: 'services/ensure-system-deps.ts', klass: 'platform-internal', why: 'the system dependency installer; unreachable from the toolbox even in the import graph, measured.' },
  { file: 'screen-share/manager.ts', klass: 'platform-internal', why: 'drives the macOS screen-sharing service with fixed system commands.' },
  { file: 'plaud/auth.ts', klass: 'platform-internal', why: 'the Plaud auth helper process, a platform-named binary.' },
  { file: 'voice/smart-turn.ts', klass: 'platform-internal', why: 'the turn-detection model files, platform-named.' },
  { file: 'voice/voice-assets.ts', klass: 'platform-internal', why: 'the bundled voice assets in the install tree.' },
  { file: 'migration/checks.ts', klass: 'platform-internal', why: 'the migration tool\'s own preflight checks.' },
  { file: 'agent/effects/toolbox-ledger.ts', klass: 'platform-internal', why: 'the boot-time ledger of process groups the toolbox started: reads and writes ONE platform-literal file under the Dojo home and signals only the groups it recorded, each re-checked against the process identity. No path or command comes from an agent.' },
  { file: 'agent/background-commands.ts', klass: 'platform-internal', why: 'the record of commands handed to the background. The record itself is the `background_commands` table (migration 213) and holds no fs work. The one `node:fs` use is `legacyRows()`: at boot, `tellAgentsOfCommandsCutByRestart` (whose one production caller is the boot step in index.ts, before any agent exists) reads the file the build before kept, `dojoDir(\'data\', \'background-commands.json\')`, a platform literal with no parameter, tells each agent its notice, and removes that one file once every notice is saved. The tool path into this module (agent/tools/person-first.ts, through recordHandOff, settleHandOff and endHandOff) and the ledger path (work/ledger-store.ts) are database writes only and never reach the fs call; nothing an agent says can name a different file. Routing it through `agent/effects/fs.ts` was refused: there is no tool call at boot, so the capability would record an agent-facing fs site that does not exist.' },
  { file: 'process-identity.ts', klass: 'platform-internal', why: 'asks `ps` for the start time and command of one integer process id, or for every command line (to find the port of the local model runner): a fixed program, argv form, no shell, no agent input.' },
  { file: 'migration/export.ts', klass: 'platform-internal', why: 'the machine-to-machine migration EXPORT writer. The migration tool is an operator-run utility that packages one install for another box; it runs outside the server tool surface entirely and its paths are the install tree and the export bundle.' },
  { file: 'migration/fs-copy.ts', klass: 'platform-internal', why: 'the migration tree copier: it walks the install tree and the export bundle, both platform-named, for the operator-run migration utility. No tool reaches it.' },
  { file: 'migration/import.ts', klass: 'platform-internal', why: 'the machine-to-machine migration IMPORT reader: it unpacks an export bundle onto a fresh install for the operator. Its paths are the bundle and the install tree, never an argument.' },
  { file: 'migration/manifest.ts', klass: 'platform-internal', why: 'the migration manifest builder: it shells out to enumerate and checksum the install tree for the operator-run migration utility. The commands and the paths are both literals.' },
  { file: 'migration/path-migration-db.ts', klass: 'platform-internal', why: 'the database step of the migration path rewriter, split out of migration/path-migration.ts (same class, same reasoning): it opens the imported database file under the install tree and rewrites old-box home paths in one transaction. Operator-run, outside the tool surface.' },
  { file: 'migration/path-migration.ts', klass: 'platform-internal', why: 'the migration path rewriter: it rewrites absolute paths recorded on the old box to the new box install root. Operator-run, outside the tool surface, on the install tree alone.' },
  { file: 'migration/step-classify.ts', klass: 'platform-internal', why: 'the migration step classifier: it inspects the source install and the environment to decide which migration steps apply. Operator-run, on platform-named paths and fixed commands.' },

  // ── HONEST LABEL: each entry states its RESIDUAL


  // Agent-influenced resource, platform-timed run.
  {
    file: 'agent/v2/steps/assemble/attachments.ts',
    klass: 'honest-label',
    why: 'A message\'s own pictures and PDFs, read from disk by the assemble step, on the platform\'s timing rather than inside a dispatch the agent opened.',
    residual: 'a file an earlier tool call influenced is read when the platform acts, so it is gate-DECIDED and not facade-carried.',
  },
  {
    file: 'microsoft/office-canvas-copy.ts',
    klass: 'honest-label',
    why: 'The canvas copy of a OneDrive workbook is brought up to date after Excel saves, when the tool call that asked for the edit has ended and the facade refuses every write.',
    residual: 'one copy under the agent\'s own uploads/onedrive folder, in a folder named by a hash and under the document\'s base name; the write is not facade-carried.',
  },
  {
    file: 'tools/file-set-count.ts',
    klass: 'honest-label',
    why: 'The file-set measure is counted by the engine at the end of a turn and at a close, outside any tool call\'s capability. Before every count the measure is checked with file_list\'s own gates for the agent (agent/tools/cat/measure-door.ts refusalFor), so the walk only reads a tree the agent\'s read grant covers.',
    residual: 'the walk itself is not facade-carried; it reads directory listings only (names and types, never contents) under the path the gates just allowed.',
  },
  {
    file: 'work/done/file-facts.ts',
    klass: 'honest-label',
    why: 'A file proof item is read when the engine checks a hand-in, outside any tool call\'s capability. Before the read the worker\'s own file_read permission is checked for that exact path (agent/permissions.ts checkPermission), so only a file the worker may read is hashed.',
    residual: 'the read itself is not facade-carried; it stats and hashes one path the gate has just allowed, and keeps at most an 8 KB excerpt.',
  },
  {
    file: 'agent/image-prep.ts',
    klass: 'honest-label',
    why: 'Image preparation runs on the platform\'s own ingest timing, outside the dispatch that produced the image. It also reads a picture kept by reference back from its file when the context is assembled.',
    residual: 'the image path came from a gate-DECIDED call; the prep read is not facade-carried.',
  },
  {
    file: 'services/media-delivery.ts',
    klass: 'honest-label',
    why: 'The one delivery of a finished media file runs after the tool call that started its job, and for a video from the poller started at boot; a converted site there would hold no capability and refuse working behaviour.',
    residual: 'the file it copies was written by a gate-DECIDED generation call into the platform generated folder; the copy into the agent uploads folder and the public link are not facade-carried.',
  },
  {
    file: 'techniques/technique-folder.ts',
    klass: 'honest-label',
    why: 'The technique folder\'s "resolve inside this folder" check, consulted by the tool-facing supporting-file writes (techniques/tools.ts, techniques/store.ts) and by the dashboard import and export. The check only reads the disk.',
    residual: 'the check only reads; the write it guards is made by its caller, which is trusted to use the returned path.',
  },
  {
    file: 'techniques/store.ts',
    klass: 'honest-label',
    why: 'The technique store is read and written from both dispatch and platform-timed paths (boot scan, trainer cycle).',
    residual: 'technique files an agent named earlier are touched on platform timing without a second check.',
  },
  {
    file: 'services/imessage-attachments.ts',
    klass: 'honest-label',
    why: 'It copies the files of an inbound text into the agent\'s uploads folder on the bridge\'s own timing.',
    residual: 'a file\'s name comes from the sender.',
  },
  {
    file: 'services/imessage-bridge.ts',
    klass: 'honest-label',
    why: 'The iMessage bridge runs as an inbound listener as well as an outbound send.',
    residual: 'an attachment an agent named in a send is staged outside that call\'s context.',
  },
  {
    file: 'services/imessage-run.ts',
    klass: 'honest-label',
    why: 'The iMessage bridge\'s process calls. Its sends run through the one Stop-bound runner (agent/stop-bound-run.ts); what it still runs itself is platform-literal: the dependency script\'s `--check-imsg` probe and macOS `sips` for an inbound HEIC photo. An agent\'s own send (imessage_send) binds the child to that agent\'s Stop through the runner. Routing it through agent/effects/proc.ts is refused: the per-call capability names the program the agent asked for, never these.',
    residual: 'the text, the recipient (allowlist-checked by the tool) and an attachment path the agent named reach imsg/osascript as arguments, gate-DECIDED by the tool but not facade-carried; the platform sends (owner notices, the auto-route) run with no call context at all.',
  },

  {
    file: 'agent/effects/kept-versions.ts',
    klass: 'honest-label',
    why: 'Keeps the copy of a file from before the day\'s first change. The copy is the engine\'s act, so no capability can refuse it.',
    residual: 'it copies a file a gate-DECIDED write named; the copy is not facade-carried.',
  },
  {
    file: 'agent/pending-attachments.ts',
    klass: 'honest-label',
    why: 'Stats the files queued for the agent\'s next message when the queue is drained.',
    residual: 'the paths were named by earlier calls; only their sizes are read.',
  },
  {
    file: 'agent/read-record.ts',
    klass: 'honest-label',
    why: 'Records a file\'s modified time when an agent reads or writes it.',
    residual: 'one stat of the path the call just used; no contents.',
  },
  {
    file: 'gateway/upload-store.ts',
    klass: 'honest-label',
    why: 'The one writer of incoming files, behind every door that accepts one.',
    residual: 'names and copied sources come from senders and earlier calls; the write stays in the agent\'s uploads folder.',
  },
  {
    file: 'services/safe-attachment-name.ts',
    klass: 'honest-label',
    why: 'Writes a received mail attachment to the uploads folder, or to the save_path the tool call named.',
    residual: 'the write to save_path is decided by the tool, not facade-carried.',
  },
  {
    file: 'microsoft/onedrive-chunk.ts',
    klass: 'honest-label',
    why: 'The one place bytes travel between this Mac and OneDrive, for the Microsoft file tools.',
    residual: 'the local path was named by a gate-DECIDED call; the transfer is not facade-carried.',
  },

  // One function serves both the tool layer and the platform, so there is no half
  // to move and a split would be a rewrite.
  {
    file: 'agent/system-control.ts',
    klass: 'honest-label',
    why: 'all 13 fs sites sit in functions the dashboard route mirrors 1:1, so every one serves both the tool layer and the route. Duplicating a body to force a split is REFUSED (a rewrite wearing a relocation\'s clothes); a partial in-file conversion is REFUSED (reach shrinks while the count stands still).',
    residual: 'dispatch-context reach through a dual-service function stays gate-DECIDED but not facade-carried.',
  },
  {
    file: 'agent/stop-bound-run.ts',
    klass: 'honest-label',
    why: 'THE ONE RUNNER for a platform program the owner\'s Stop can cut. The screen-control tools (agent/system-control.ts, the entry above: osascript), the screen picture (agent/screen-picture.ts: screencapture, sips) and the iMessage sends (services/imessage-run.ts: imsg, osascript) both call it. It runs ONLY the program its caller names from those fixed lists, argv form, no shell, and binds each child to the Stop through agent/effects/proc-tree.ts. Routing it through agent/effects/proc.ts is refused: the per-call capability names the program the agent asked for, never these.',
    residual: 'dispatch-context reach through a dual-service function stays gate-DECIDED but not facade-carried, as for agent/system-control.ts; a platform send runs with no call context at all.',
  },
  {
    file: 'services/canvas-html.ts',
    klass: 'honest-label',
    why: 'all 3 fs sites are in one export with exactly two callers, one of them the tool layer and one the platform.',
    residual: 'dispatch-context reach through a dual-service function stays gate-DECIDED but not facade-carried.',
  },
  {
    file: 'services/office-render.ts',
    klass: 'honest-label',
    why: 'both fs sites are inside a function serving both populations.',
    residual: 'dispatch-context reach through a dual-service function stays gate-DECIDED but not facade-carried.',
  },
  {
    file: 'techniques/versioning.ts',
    klass: 'honest-label',
    why: 'the version writer serves the technique tools and the platform\'s own maintenance path out of one body.',
    residual: 'dispatch-context reach through a dual-service function stays gate-DECIDED but not facade-carried.',
  },
  {
    file: 'techniques/dependencies.ts',
    klass: 'honest-label',
    why: 'the dependency installer is reached from the technique tools and from the platform install path through the same function.',
    residual: 'dispatch-context reach through a dual-service function stays gate-DECIDED but not facade-carried.',
  },
  {
    file: 'plaud/client.ts',
    klass: 'honest-label',
    why: 'the Plaud client\'s fs use sits in a function reached by both the tool verbs and the platform sync.',
    residual: 'dispatch-context reach through a dual-service function stays gate-DECIDED but not facade-carried; the npx spawn is a fixed program the argv of which the client builds.',
  },
  {
    file: 'services/video-generation.ts',
    klass: 'honest-label',
    why: 'ensureGeneratedDir is called by BOTH submitVideoJob (dispatch) and fetchVideoAsset (the boot-resumed poller), so one function serves both populations and there is no half to move. All three forced alternatives are refused by name.',
    residual: 'dispatch-context reach through a dual-service function stays gate-DECIDED but not facade-carried.',
  },

  // The canvas watch.
  {
    file: 'agent/canvas-watch.ts',
    klass: 'honest-label',
    why: 'This module holds exactly the two watch calls and nothing else, deliberately: the smaller the honest-label residual, the more the excluded list means. The watched path is set from BOTH populations (a tool opening a canvas, and the dashboard\'s hydrate-on-mount through GET /api/canvas) and the callback fires from a polling timer OUTSIDE any dispatch.',
    residual: 'the watched path was chosen inside a gate-DECIDED call and is not facade-carried when the timer fires.',
  },

  // ── NAMED EXCLUSION ──────────────────────────────────────────────────────
  {
    file: 'services/public-share.ts',
    klass: 'named-exclusion',
    why: 'Content-derived resolution was tried and does not survive contact, for two independent reasons. (1) THE ENUMERATION CANNOT BE ONE RESOLUTION POINT. Which assets exist is decided by five sequential String.replace passes, each running over the output of the previous, and the rewrite IS the enumeration; a gate-loop scan would be a SECOND traversal of a different text: two answers to one question, which is the two-chances-to-disagree disease this project deletes. Restructuring the handler to enumerate first and rewrite from the enumeration is a rewrite of the mechanism, which a relocation may never be. (2) THE RESOLUTION WOULD RUN AHEAD OF THE DENY THAT PROTECTS IT. Content-derived resolution means READING the shared file\'s bytes at gate-loop time, and share_publicly\'s sensitive-path refusal lives in the HANDLER (sharePathGuard), not in the gate loop, so the platform would read and scan a denied .html (the deny rows include whole directories: ~/.ssh, ~/.config/gcloud, the dojo secret store) before the refusal that exists to stop it. Making the resolver ask the deny first is the facade growing a permission predicate, refused outright. THE PARTIAL WAS ALSO REFUSED: declaring only the ~/.dojo/out write tree and converting only those sites is a partial in-file conversion: reach shrinks while the count stands still.',
    residual: 'the deliberate absolute/file:// asset capability and the per-asset copies stay gate-DECIDED and are not facade-carried; the two live sensitive-path denials at this site are untouched and byte-identical.',
  },
];

/** Just the file paths, for the eslint override block. */
export const EFFECT_IMPORT_EXCLUDED_FILES = EFFECT_IMPORT_EXCLUSIONS.map((e) => e.file);
