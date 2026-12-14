// The screen picture and its one permission sentence, apart from system-control.ts so that
// gateway callers never load the model call, the agent runtime or the tools door through here.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { screencaptureArgv } from './system-control-argv.js';
import { runBoundToTheStop as run } from './stop-bound-run.js';   // the one runner, bound to the owner's stop

// The one sentence macOS gives when Screen Recording is not granted; exported so callers
// can recognise it without duplicating the text.
export const SCREEN_PERMISSION_WORDS =
  'Screenshot capture failed, file was not created. Ensure screen recording permission is granted in System Settings → Privacy & Security → Screen Recording.';

/** Takes a screen picture (a region, or one window) into a new temp file; null when no file appeared. */
export async function takeScreenPicture(
  opts: { region?: { x: number; y: number; width: number; height: number }; windowId?: number; agentId?: string },
): Promise<string | null> {
  const tmpDir = path.join(os.tmpdir(), 'dojo-screenshots');
  fs.mkdirSync(tmpDir, { recursive: true });
  const out = path.join(tmpDir, `screen_${randomUUID()}.png`);
  // The output path is ONE argv element: directories with spaces work by construction.
  await run('screencapture', screencaptureArgv(out, opts.region ?? null, opts.windowId), { agentId: opts.agentId, timeout: 10000 });
  return fs.existsSync(out) ? out : null;
}
