// The one place that answers which earlier version of a file is kept, and where: the copy from
// before today's first change lives under ~/.dojo/kept/<day>/<original path> for seven days.
// Plain node:fs on purpose: the copy is the engine's act, not the agent's, so the agent's
// capability can never refuse it, and a kept version never blocks or slows the write it guards.

import fs from 'node:fs';
import path from 'node:path';
import { dojoDir } from '../../home.js';
import { createLogger } from '../../logger.js';
import { canonicalizeAgentPath } from '../path-resolve.js';
import { denyRuleFor, isSensitivePath } from '../brokers/deny.js';

const logger = createLogger('kept-versions');

/** A larger file is left uncopied rather than doubling its bytes on disk. */
const KEEP_MAX_BYTES = 100 * 1024 * 1024;

/** The folder holding every kept version. A function, not a constant: tests move the home per case. */
export function keptRoot(): string {
  return dojoDir('kept');
}

function dayOf(d: Date): string {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

/** The copy's path; the kept tree mirrors the original absolute path under a dated folder. */
function copyPathFor(agentPath: string, day: string): string {
  return path.join(keptRoot(), day, agentPath);
}

/** Copy `real` under today's folder, once a day, unless a read rule or the kept tree itself covers it. */
export function keepBeforeChange(file: { path: string; real: string }): void {
  try {
    const stat = fs.statSync(file.real, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > KEEP_MAX_BYTES) return;
    const root = keptRoot();
    for (const x of [file.path, file.real]) {
      // No viewer argument: an unknown viewer stays bound, so a file any agent is kept from reading is never copied.
      if (x === root || x.startsWith(root + path.sep) || isSensitivePath(x) || denyRuleFor(x, 'global_read')) return;
    }
    const copy = copyPathFor(file.path, dayOf(new Date()));
    if (fs.existsSync(copy)) return;
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    // Copied under a passing name and renamed last, so the kept path exists only once the copy is whole.
    const partial = `${copy}.kept-partial`;
    try {
      fs.copyFileSync(file.real, partial, fs.constants.COPYFILE_FICLONE);
    } catch (err) {
      fs.rmSync(partial, { force: true });
      throw err;
    }
    fs.renameSync(partial, copy);
  } catch (err) {
    logger.warn('kept-version copy failed', { path: file.path, error: err instanceof Error ? err.message : String(err) });
  }
}

/** The sentence naming today's copy of this file, or '' when there is none. */
export function keptVersionLine(filePath: string): string {
  const copy = copyPathFor(canonicalizeAgentPath(filePath), dayOf(new Date()));
  if (!fs.existsSync(copy)) return '';
  const until = new Date();
  until.setDate(until.getDate() + 7);
  return `\nIts version from before today's first change is kept at ${copy} until ${dayOf(until)}. To put it back, copy that file over it.`;
}

/** Remove the day folders past the seven days; names that are not dates are left alone. */
export function pruneKeptVersions(): void {
  try {
    const root = keptRoot();
    if (!fs.existsSync(root)) return;
    const oldestKept = new Date();
    oldestKept.setDate(oldestKept.getDate() - 7);
    const oldest = dayOf(oldestKept);
    for (const name of fs.readdirSync(root)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(name) && name < oldest) {
        fs.rmSync(path.join(root, name), { recursive: true, force: true });
      }
    }
  } catch (err) {
    logger.warn('kept-version prune failed', { error: err instanceof Error ? err.message : String(err) });
  }
}
