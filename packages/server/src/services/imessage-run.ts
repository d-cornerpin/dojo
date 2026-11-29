// Runs `imsg` and `osascript` asynchronously, so a send never blocks the event loop.
// An agent's send is cut by the owner's Stop (`agent/effects/proc-tree.ts`); a platform send binds to no Stop.
// The spawn and timeout runner is `agent/stop-bound-run.ts`. Also holds the imsg probe and HEIC conversion.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { homeDir } from '../home.js';
import { runBoundToTheStop } from '../agent/stop-bound-run.js';

export { wasCutByTheStop, wasNeverStarted, type CutByTheStop } from '../agent/stop-bound-run.js';

export function runMessagesProgram(program: string, argv: readonly string[], opts: { timeout: number; agentId?: string }): Promise<string> {
  return runBoundToTheStop(program, argv, opts);
}

export const IMSG_CANDIDATE_PATHS = ['/opt/homebrew/bin/imsg', '/usr/local/bin/imsg', `${homeDir()}/.dojo/bin/imsg`];

// The script that installs and repairs imsg also answers whether one can send: one probe, not two.
// At ../../scripts from this file, in dev (src/services) and prod (dist/services).
export function systemDepsScript(): string | null {
  const p = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'ensure-system-deps.sh');
  return fs.existsSync(p) ? p : null;
}

function findImsg(): string | null {
  const script = systemDepsScript();
  for (const p of script ? [...IMSG_CANDIDATE_PATHS, 'imsg'] : []) {
    try {
      execFileSync('bash', [script!, '--check-imsg', p], { timeout: 10000, stdio: 'ignore' });
      return p;
    } catch { /* missing or cannot send: try the next candidate */ }
  }
  return null;
}

let imsgPathCached: string | null | undefined = undefined;
export function getImsgPath(): string | null {
  if (imsgPathCached === undefined) imsgPathCached = findImsg();
  return imsgPathCached;
}
/** A fresh install or repair is used at the next send, with no restart. */
export function forgetImsgPath(): void { imsgPathCached = undefined; }

export function convertHeicToJpeg(srcPath: string, destPath: string): void {
  // HEIC to JPEG (vision models reject HEIC). Argument array, no shell: the file name comes from the sender's phone.
  execFileSync('/usr/bin/sips', ['-s', 'format', 'jpeg', srcPath, '--out', destPath], { stdio: 'pipe', timeout: 30_000 });
}
