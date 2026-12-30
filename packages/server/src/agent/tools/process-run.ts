// THE SHARED BODY OF BOTH EXEC DOORS: one runner, so two doors cannot drift into two output formats.
// `auditLog` is injected rather than imported, which is what keeps this module a toolbox-free leaf.

import { resolveHomePath, statOf } from '../path-resolve.js';
import os from 'node:os';
import { execSimpleCommands } from '../exec-grammar.js';
import { isSudoLine } from '../brokers/sudo-policy.js';
import { SUDO_WANTS_PASSWORD, sudoPasswordPromptMessage } from '../brokers/sudo-copy.js';
import { numberArg } from './pagination.js';
import { silentWindowMs } from '../../tracker/silent-window.js';
import { runWithIdleBound } from './process-idle-bound.js';
import { namedFileSecrets, redactText } from '../../inspect/redact.js';

// `execFile` never consults a shell, which is what makes `exec({argv})` argv-no-shell; the shell
// door reaches /bin/zsh by `-c` through this same single spawning call, carrying the call's capability.

// THE EXEC CLOCK BOUNDS SILENCE, NOT WORK: these numbers bound the gap between two output writes,
// not a command's total life: one that is talking runs, one quiet for the whole window is killed.
/** setTimeout's own largest delay (a larger one fires at once); a technical edge, not a policy. */
const LARGEST_TIMER_MS = 2 ** 31 - 1;

// The output is returned WHOLE: the executor keeps it and the agent reads any part of it.

/** How long a command may stay quiet: the agent's own `timeout` when it asks, else its silent window. */
export function processTimeout(raw: unknown, agentId: string): number {
  const coerced = numberArg(raw);
  const asked = coerced !== null && coerced > 0 ? coerced : silentWindowMs(agentId);
  return Math.min(asked, LARGEST_TIMER_MS);
}

/** No folder named means "inherit the server's cwd"; a named one that does not exist is an `error`, never that
 *  default, so a mistyped folder cannot send a command into the Dojo's own. */
export function resolveProcessCwd(raw: unknown): { cwd?: string; error?: string } {
  const named = String(raw ?? '');
  if (named.trim() === '') return {};
  if (statOf(named)?.isDirectory()) return { cwd: resolveHomePath(named) };
  return { error: `Error: cwd "${named}" is not an existing folder; nothing was run.` };
}

/** The failure translation both doors share: never "failed (exit unknown)" for a timeout or ENOENT. */
function processFailureReason(err: unknown, timeout: number): { reason: string; messageFallback: string } {
  const error = err as {
    stderr?: string; stdout?: string; message?: string;
    code?: number | string; signal?: NodeJS.Signals; killed?: boolean;
  };
  let reason: string;
  if (error.killed) {
    // The reason NAMES WHICH BOUND FIRED: the runner's `message` says silence ended it, not the clock.
    reason = error.message
      ? `stopped: ${error.message} (killed by ${error.signal})`
      : `timed out after ${Math.round(timeout / 1000)}s (killed by ${error.signal})`;
  } else if (error.signal) {
    reason = `killed by ${error.signal}`;
  } else if (error.code === 'ENOENT') {
    reason = 'command not found (ENOENT), check spelling, PATH, or quote your command properly';
  } else if (typeof error.code === 'number') {
    reason = `exit ${error.code}`;
  } else if (typeof error.code === 'string') {
    reason = `failed (${error.code})`;
  } else {
    reason = 'failed (exit unknown)';
  }
  let messageFallback = '';
  if (!error.stdout && !error.stderr && error.message) {
    messageFallback = error.message.replace(/^Command failed:[^\n]*\n?/, '').trim();
  }
  return { reason, messageFallback };
}

/** What a command that printed nothing answers with. */
export const NO_OUTPUT = '(command completed with no output)';

function formatProcessResult(outcome: { stdout: string; stderr: string; reason: string | null; messageFallback: string }): string {
  const out = (outcome.stdout ?? '').trim();
  const err = (outcome.stderr ?? '').trim();
  const parts: string[] = [];
  if (outcome.reason) parts.push(`command_failed: ${outcome.reason}`);
  if (out) parts.push(`stdout:\n${out}`);
  if (err) parts.push(`stderr:\n${err}`);
  if (outcome.reason && outcome.messageFallback) parts.push(`node_error:\n${outcome.messageFallback}`);
  if (parts.length === 0) return NO_OUTPUT;
  return parts.join('\n\n');
}

export type ProcessAudit = (target: string, result: 'success' | 'error', detail: string) => void;

/** ONE runner for both doors: same caps, same audit shape, same failure translation. */
export async function runProcess(input: {
  /** What the audit row records as the target: the argv line, or the whole script. */
  auditTarget: string;
  file: string;
  argv: string[];
  timeout: number;
  cwd: string | undefined;
  audit: ProcessAudit;
  /** A person's message can hand the call back while the command runs; absent, the call waits for it. */
  personFirst?: PersonFirst;
  /** true: hand the command to the background as soon as it has started. */
  background?: boolean;
  /** A line to watch for: the command goes to the background, and the first line containing it wakes the agent. */
  wakeOn?: string;
  /** Extra environment values for the child, laid over the server's own environment. */
  env?: Record<string, string>;
}): Promise<string> {
  const { auditTarget, file, argv, timeout, cwd, personFirst, wakeOn, env } = input;
  // `timeout` bounds OUTPUT SILENCE here, not total duration; the run streams so each chunk re-arms it.
  let pid: number | undefined;
  const startedAt = Date.now();
  const handsOff = Boolean(input.background || wakeOn);
  // The watch starts BEFORE the child: only a message arriving after this instant hands the call back.
  const watch = handsOff ? undefined : personFirst?.watchFrom(startedAt);
  // One wake per command: once the watched line has woken, whatever the log prints after it stays quiet.
  let lineWoke = false;
  const blankWatched = namedFileBlanker(auditTarget, cwd);
  const running = runWithIdleBound(file, argv, {
    idleMs: timeout,   // no total-life cap on the agent's own command
    ...(cwd ? { cwd } : {}),
    ...(env ? { env } : {}),
    onSpawn: (p) => { pid = p; },
    ...(wakeOn ? {
      onLine: (line) => {
        if (lineWoke || !line.toLowerCase().includes(wakeOn.toLowerCase())) return;
        lineWoke = true;
        personFirst?.lineSeen(pid, blankWatched(line), wakeOn);
      },
    } : {}),
  });
  const settle = (p: Promise<{ stdout: string; stderr: string }>): Promise<string> => settleProcess(p, input);
  if (handsOff && personFirst && pid !== undefined) {
    // `onSpawn` ran inside the call above: a pid means the command is already going.
    personFirst.handedBack(pid, settle(running));
    return handBackText(pid, 'asked');
  }
  if (!personFirst || !watch) return settle(running);
  const outcome = settle(running);
  const first = await Promise.race([outcome.then((text) => ({ text })), watch.arrived]);
  watch.cancel();
  if (typeof first === 'object') return first.text;
  personFirst.handedBack(pid, outcome);
  return handBackText(pid, first);
}

/** One background hand-off, as the exec door wires it (`tools/person-first.ts`). */
export interface PersonFirst {
  /** Resolves when a person's message ARRIVES after this instant, or when the one who waits on the turn is still unheard. */
  watchFrom(startedAt: number): { arrived: Promise<'person' | 'unheard'>; cancel(): void };
  /** The call was handed back: own the still-running command, and hand its result over when it ends. */
  handedBack(pid: number | undefined, outcome: Promise<string>): void;
  /** A watched background command printed the line it was started to watch for. */
  lineSeen(pid: number | undefined, line: string, wakeOn: string): void;
}

/** How the handed-back command ends: by its own group kill, or by Stop when no pid is known. */
const handBackTail = (pid: number | undefined): string => pid !== undefined
  ? `\`kill -- -${pid}\` through the shell ends it and everything it started, and so does the Stop button.`
  : 'The Stop button ends it.';

/** What the call answers with once the command went to the background, by who asked for it. */
export function handBackText(pid: number | undefined, reason: 'person' | 'unheard' | 'asked'): string {
  if (reason === 'unheard') {
    return `[This command is still running, now in the background${pid !== undefined ? ` (pid ${pid})` : ''}. Its result is NOT available yet: the Dojo hands it to you `
      + `and wakes you when the command ends, also after this turn. Starting it again would run it twice and bring the result no sooner. ${handBackTail(pid)}]`;
  }
  const asked = reason === 'asked';
  const moved = asked
    ? 'Moved to the background as you asked'
    : 'A message from a person arrived while this command was running, and it comes first, so the command was moved to the background';
  const notYet = asked
    ? 'Its result is NOT available yet: the Dojo wakes you with it when the command ends. Do not run anything that needs its result before then.'
    : 'Its result is NOT available yet. Nothing that depends on this command\'s result can run now: '
      + 'wait for the Dojo to hand you the result, which it does when the command ends, and wake you.';
  const group = !asked && pid !== undefined ? `It is still running as process group ${pid}; ` : '';
  return `[${moved}${pid !== undefined ? ` (pid ${pid})` : ''}. ${notYet} ${group}${handBackTail(pid)}]`;
}

/** Blanks text with the lines of the hidden files `command` names, read at its first use, so a file it wrote by then counts. */
const namedFileBlanker = (command: string, cwd: string | undefined, named?: string[]) =>
  (text: string): string => redactText(text, [], named ??= namedFileSecrets(command, cwd));

async function settleProcess(
  running: Promise<{ stdout: string; stderr: string }>,
  input: { auditTarget: string; timeout: number; audit: ProcessAudit; cwd: string | undefined },
): Promise<string> {
  const { auditTarget, timeout, audit } = input;
  const blank = namedFileBlanker(auditTarget, input.cwd);
  try {
    // A secret the command prints is blanked before the audit row, the agent and the store see it.
    const { stdout, stderr } = await running;
    const out = blank((stdout ?? '').trim());
    const err = blank((stderr ?? '').trim());
    audit(auditTarget, 'success',
      err ? `stdout: ${out.slice(0, 250)} | stderr: ${err.slice(0, 250)}` : out.slice(0, 500));
    return formatProcessResult({ stdout: out, stderr: err, reason: null, messageFallback: '' });
  } catch (err: unknown) {
    const error = err as { stderr?: string; stdout?: string };
    const { reason, messageFallback } = processFailureReason(err, timeout);
    const out = blank((error.stdout ?? '').trim());
    const errStream = blank((error.stderr ?? '').trim());
    audit(auditTarget, 'error',
      `${reason} | stderr: ${errStream.slice(0, 250) || '(empty)'} | stdout: ${out.slice(0, 250) || '(empty)'}`);
    const sudoHelp = SUDO_WANTS_PASSWORD.test(errStream) && execSimpleCommands(auditTarget, false).some(isSudoLine)
      ? `\n\n${sudoPasswordPromptMessage(os.userInfo().username)}` : '';
    return formatProcessResult({ stdout: out, stderr: errStream, reason, messageFallback: blank(messageFallback) }) + sudoHelp;
  }
}
