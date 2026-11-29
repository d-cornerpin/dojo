// Runs the bundled ensure-system-deps.sh at server startup; the script is the single source of truth for required
// brew packages. It runs at startup rather than in the update flow because launchd restarts the server after every
// update, so the new version's code always runs. Its INSTALLED:/FAILED: markers are broadcast as
// a dashboard toast and a standing owner notice.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { systemDepsScript, forgetImsgPath } from './imessage-run.js';
import { tellOwner, ownerConditionCleared } from '../healer/owner-notices.js';

const execFileAsync = promisify(execFile);
const logger = createLogger('ensure-system-deps');

// launchd starts processes with a minimal PATH; brew lives in /opt/homebrew or /usr/local.
const EXTENDED_PATH = [
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/local/bin',
  '/usr/local/sbin',
  process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin',
].join(':');

/** `FAILED:<pkg> <why>`: the words after the package say why, for the person. */
function parseMarkers(output: string): { installed: string[]; failed: Array<{ pkg: string; why?: string }> } {
  const installed: string[] = [];
  const failed: Array<{ pkg: string; why?: string }> = [];
  for (const line of output.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('INSTALLED:')) installed.push(trimmed.slice('INSTALLED:'.length).trim());
    const failure = /^FAILED:(\S+)\s*(.*)$/.exec(trimmed);
    if (failure) failed.push({ pkg: failure[1], why: failure[2] || undefined });
  }
  return { installed, failed };
}

export async function ensureSystemDeps(): Promise<void> {
  // Escape hatch for non-production boots (e.g. the release-gate smoke boot): never touch Homebrew or the network.
  if (process.env.DOJO_SKIP_SYSTEM_DEPS === '1') {
    logger.info('DOJO_SKIP_SYSTEM_DEPS=1 — skipping system-dependency check');
    return;
  }

  const scriptPath = systemDepsScript();
  if (!scriptPath) {
    logger.warn('ensure-system-deps.sh not found — skipping dep check');
    return;
  }

  logger.info('Running system-dependency check', { script: scriptPath });

  let stdout = '';
  let stderr = '';
  try {
    const result = await execFileAsync('bash', [scriptPath], {
      timeout: 300_000, // 5 min: brew can be slow on first run / cold cache
      env: { ...process.env, PATH: EXTENDED_PATH },
      maxBuffer: 1024 * 1024,
    });
    stdout = result.stdout;
    stderr = result.stderr;
  } catch (err) {
    // The script always exits 0, so a rejection is a worse failure (missing bash, timeout).
    logger.warn('System-deps script failed to run', {
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  if (stdout.trim()) logger.info('System-deps script output', { output: stdout.trim() });
  if (stderr.trim()) logger.warn('System-deps script stderr', { output: stderr.trim() });

  // A fresh install is a toast to the tabs open now; a failure is a standing owner notice, there at his next look,
  // and the reason the iMessage file send gives. A run with no failure ends every such notice.
  const { installed, failed } = parseMarkers(stdout);
  if (installed.includes('imsg')) forgetImsgPath();
  for (const pkg of installed) {
    broadcast({ type: 'system:dep_installed', data: { pkg, status: 'installed' } });
    ownerConditionCleared(`dep:${pkg}`);
  }
  if (failed.length === 0) ownerConditionCleared('dep:', true);
  for (const { pkg, why } of failed) {
    tellOwner(`dep:${pkg}`, `The system program ${pkg} could not be installed${why ? `: ${why}` : ''}. What needs it stays off until it is; the Dojo checks again at each start.`);
  }
}
