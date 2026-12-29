// System control tools: mouse, keyboard, AppleScript.
// NO SHELL HERE: every call spawns a program with an argv vector (see `run`), so
// model-chosen bytes never reach a parser. The vectors are built, PRE-SPLIT where a
// program takes several arguments, in the pure module `system-control-argv.ts`.
// One runner binds every spawn to the owner's stop: `runBoundToTheStop`, imported as
// `run` from `stop-bound-run.ts`; no call here runs unbound.

import { outsideSpan } from '@dojo/shared';
import { createLogger } from '../logger.js';
import {
  clickArgv, moveArgv, keyComboArgv, typeTextArgv,
} from './system-control-argv.js';
import { actingOnScreen, scriptShowsOnScreen } from '../screen-share/work.js';
import { runBoundToTheStop as run, programOnPath, wasNeverStarted } from './stop-bound-run.js';   // the one runner, bound to the owner's stop

const logger = createLogger('system-control');

// Only a found program is remembered, so installing it is enough: no restart.
let cliclickFound = false;
const checkCliclick = (): boolean => (cliclickFound ||= programOnPath('cliclick'));

/** Without the Accessibility permission cliclick does nothing, warns on stderr and exits 0. */
const failed = (stderr: string): boolean => /accessibility privileges not enabled/i.test(stderr);

/** The setup page's question. `p:.` only reads where the mouse is. */
export const inputPermission = (PATH: string): Promise<'granted' | 'denied'> =>
  run('cliclick', ['p:.'], { timeout: 3000, env: { PATH }, failed }).then(() => 'granted', () => 'denied');

export async function mouseClick(
  agentId: string,
  args: { x: number; y: number; click_type?: string },
): Promise<string> {
  if (!['left', 'right', 'double'].includes(args.click_type ?? 'left')) return 'Error: click_type is left, right or double.';
  if (!checkCliclick()) {
    return 'Error: cliclick is not installed. Install with: brew install cliclick';
  }

  const { x, y, click_type = 'left' } = args;

  logger.info('Mouse click', { x, y, click_type }, agentId);
  actingOnScreen(agentId);

  try {
    await run('cliclick', clickArgv(x, y, click_type), { agentId, timeout: 5000, failed });
    return `Clicked ${click_type} at (${x}, ${y})`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Mouse click failed', { error: msg }, agentId);
    return `Error: Mouse click failed: ${msg}`;
  }
}

export async function mouseMove(
  agentId: string,
  args: { x: number; y: number },
): Promise<string> {
  if (!checkCliclick()) {
    return 'Error: cliclick is not installed. Install with: brew install cliclick';
  }

  const { x, y } = args;

  logger.info('Mouse move', { x, y }, agentId);
  actingOnScreen(agentId);

  try {
    await run('cliclick', moveArgv(x, y), { agentId, timeout: 5000, failed });
    return `Mouse moved to (${x}, ${y})`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Mouse move failed', { error: msg }, agentId);
    return `Error: Mouse move failed: ${msg}`;
  }
}

export async function keyboardType(
  agentId: string,
  args: { text?: string; key_combo?: string },
): Promise<string> {
  if (!checkCliclick()) {
    return 'Error: cliclick is not installed. Install with: brew install cliclick';
  }

  const { text, key_combo } = args;

  if (!text && !key_combo) {
    return 'Error: Either text or key_combo must be provided';
  }

  logger.info('Keyboard input', { textLength: text?.length, key_combo }, agentId);
  const keys = key_combo ? keyComboArgv(key_combo) : null;
  if (key_combo && !keys) return `Error: Unknown key combo: ${key_combo}`;
  actingOnScreen(agentId);

  let typed = '';
  try {
    if (text) {
      // No escaping: the text is one argv element, so there is no quote to close
      // and no shell to close it into.
      await run('cliclick', typeTextArgv(text), { agentId, timeout: 10_000 + 80 * text.length, failed });
      typed = `Typed ${text.length} characters.`;
    }
    if (!keys) return typed;
    await run('cliclick', keys, { agentId, timeout: 5000, failed });
    return `${typed} Key combo pressed: ${key_combo}`.trim();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Keyboard input failed', { error: msg }, agentId);
    const partial = text && !wasNeverStarted(err) ? 'Some of the text may have been typed. Look at the field before typing again.' : '';
    return `Error: Keyboard input failed: ${msg}\n${typed ? `${typed} Do not type the text again.` : partial}`.trim();
  }
}

// Five minutes: an AppleScript driving a large mailbox or a Finder batch is legitimately
// slow, and its side effects are not transactional, so a wrong cut leaves a half-applied change.
const APPLESCRIPT_CEILING_MS = 5 * 60_000;

export async function applescriptRun(
  agentId: string,
  args: { script: string; env?: Record<string, string> },
): Promise<string> {
  const { script } = args;

  logger.info('Running AppleScript', { scriptLength: script.length }, agentId);
  if (scriptShowsOnScreen(script)) actingOnScreen(agentId);

  try {
    // `osascript -` reads the script from STDIN, so the script text never appears
    // on a command line. The authorization gate (`brokers/applescript.ts`) reads the
    // script, including any `do shell script` payload inside it, before this runs.
    const result = await run('osascript', ['-'], { agentId,
      // osascript produces no incremental output: there is no progress signal to
      // re-arm on, so the bound is a flat CEILING, set where a real script does not
      // reach it; only a wedged `osascript` holding a UI dialog ever hits it, and the
      // kill states plainly that it fired. A bound must exist: it cannot run forever.
      timeout: APPLESCRIPT_CEILING_MS,
      input: script,
      maxBuffer: 1024 * 1024,
      ...(args.env === undefined ? {} : { env: args.env }),
    });

    return result.trim() ? outsideSpan(result.trim()) : '(AppleScript completed with no output)';
  } catch (err: unknown) {
    // The runner's message carries both the reason and what the script wrote to stderr.
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('AppleScript failed', { error: msg.slice(0, 500) }, agentId);
    return `AppleScript error: ${msg.slice(0, 1000)}`;
  }
}
