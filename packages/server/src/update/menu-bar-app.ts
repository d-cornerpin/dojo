// An update never replaces the menu bar app, so a menu bar change since the owner's install cannot reach him.
// This puts the release's app where the installed one is and starts it again.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from '../logger.js';

const logger = createLogger('menu-bar-app');

function isWritable(p: string): boolean {
  try { fs.accessSync(p, fs.constants.W_OK); return true; } catch { return false; }
}

/**
 * Swap `<appsDir>/DOJO.app` for the release's copy, then restart it. Best effort: an update that installed
 * the platform succeeded, so nothing here may fail it or throw. An old install owned by root is skipped.
 */
export function refreshMenuBarApp(newApp: string, appsDir = '/Applications'): void {
  try {
    const installed = path.join(appsDir, 'DOJO.app');
    const stale = path.join(appsDir, `.DOJO.app.old-${process.pid}`);
    const fresh = path.join(appsDir, `.DOJO.app.new-${process.pid}`);
    if (!fs.existsSync(newApp) || !fs.existsSync(installed) || !isWritable(appsDir) || !isWritable(installed)) {
      logger.info('Menu bar app was not replaced during the update', { appsDir });
      return;
    }
    execFileSync('ditto', [newApp, fresh]);
    try {
      // A rename onto a non-empty folder fails, so the old app moves aside before the new one takes its place.
      fs.renameSync(installed, stale);
      try {
        fs.renameSync(fresh, installed);
      } catch (err) {
        fs.renameSync(stale, installed); // put the old app back before giving up on the swap
        throw err;
      }
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
    }
    fs.rmSync(stale, { recursive: true, force: true });
    // Each is best effort on its own: the new app stays installed whether or not the running one is replaced.
    try { execFileSync('pkill', ['-x', 'DOJO']); } catch { /* not running */ }
    try { execFileSync('open', ['-g', installed]); } catch { /* the owner can open it */ }
    logger.info('Menu bar app replaced during the update', { appsDir });
  } catch (err) {
    logger.warn('Menu bar refresh during update failed (non-fatal)', { error: err instanceof Error ? err.message : String(err) });
  }
}