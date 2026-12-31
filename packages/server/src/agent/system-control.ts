// AppleScript, run by `osascript` with an argv vector: no shell, so model-chosen bytes never reach a parser, and bound
// to the owner's Stop by the one runner.

import { outsideSpan } from '@dojo/shared';
import { createLogger } from '../logger.js';
import { actingOnScreen, scriptShowsOnScreen } from '../screen-share/work.js';
import { runBoundToTheStop as run } from './stop-bound-run.js';   // the one runner, bound to the owner's stop

const logger = createLogger('system-control');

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
    // The runner's message is its own reason line, then what the script wrote to stderr: that part is outside text.
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('AppleScript failed', { error: msg.slice(0, 500) }, agentId);
    return `AppleScript error: ${msg.slice(0, 1000).replace(/\n([\s\S]+)/, (_, said: string) => `\n${outsideSpan(said)}`)}`;
  }
}
