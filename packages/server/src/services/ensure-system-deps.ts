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

/** `FAILED:<pkg> <why>`: the words after the package say why, for the person. `fine`: installed or already present. */
function parseMarkers(output: string): { installed: string[]; fine: string[]; failed: Array<{ pkg: string; why?: string }> } {
  const marked = (kind: string): string[] => output.split('\n').flatMap((l) => new RegExp(`^${kind}:(\\S+)`).exec(l.trim())?.[1] ?? []);
  const installed = marked('INSTALLED');
  const failed = output.split('\n').flatMap((l) => {
    const m = /^FAILED:(\S+)\s*(.*)$/.exec(l.trim());
    return m ? [{ pkg: m[1], why: m[2] || undefined }] : [];
  });
  return { installed, fine: [...installed, ...marked('PRESENT')], failed };
}

const IMSG_PERMISSION = 'The iMessage helper (imsg) was just installed or rebuilt, and macOS may treat it as a new program. If files sent by '
  + 'iMessage stop arriving, open System Settings, Privacy & Security, Automation, and allow it to control Messages.';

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
  // and the reason the iMessage file send gives. A package reported fine ends its notice.
  const { installed, fine, failed } = parseMarkers(stdout);
  if (installed.includes('imsg')) forgetImsgPath();
  for (const pkg of installed) broadcast({ type: 'system:dep_installed', data: { pkg, status: 'installed' } });
  for (const pkg of fine) ownerConditionCleared(`dep:${pkg}`);
  // A new build is a new program to macOS (signed ad hoc), so the leave it had to control Messages may be gone.
  if (installed.includes('imsg')) { ownerConditionCleared('dep:imsg-permission'); tellOwner('dep:imsg-permission', IMSG_PERMISSION); }
  for (const { pkg, why } of failed) {
    tellOwner(`dep:${pkg}`, `The system program ${pkg} could not be installed${why ? `: ${why}` : ''}. What needs it stays off until it is; the Dojo checks again at each start.`);
  }
}
