import path from 'node:path';
import { getDb } from './db/connection.js';
import { takeOverride } from './db/migration-backup.js';
import { homeDir } from './home.js';
import { createLogger } from './logger.js';
import { confirmHealthy, readMarker, type UpdateMarker } from './update-state.js';

const logger = createLogger('update-episode');

// How long a self-update boot must stay continuously up before its update-state marker flips to healthy.
const HEALTH_CONFIRM_DELAY_MS = 90_000;

export function episodeSummary(): Pick<UpdateMarker, 'phase' | 'targetVersion' | 'previousVersion' | 'failedReason'> | null {
  const m = readMarker();
  return m && m.phase !== 'idle' ? { phase: m.phase, targetVersion: m.targetVersion, previousVersion: m.previousVersion, failedReason: m.failedReason } : null;
}

// For a self-update boot, re-check the DB after ~90s of uptime and mark the episode healthy; a crash
// before then leaves it to the watchdog.
export function scheduleUpdateHealthConfirm(): void {
  const marker = readMarker();
  if (!marker) return;
  if (marker.phase !== 'booting-new' && marker.phase !== 'booting-restore' && marker.phase !== 'rolled-back') return;
  if (marker.confirmedHealthyAt) return;
  setTimeout(() => {
    try {
      getDb().prepare('SELECT 1').get();
    } catch (err) {
      logger.warn('Update health check: DB self-check failed, leaving the update episode open for the watchdog', {
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    if (confirmHealthy()) {
      logger.info('Update health check: self-update boot confirmed healthy, update episode cleared');
      takeOverride(path.join(homeDir(), '.dojo', 'data'));
    }
  }, HEALTH_CONFIRM_DELAY_MS);
}
