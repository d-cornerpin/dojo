// Nightly disk reclaim, run in the vault maintenance window before the Dreamer wakes: VACUUM only for a large win
// (free pages over 10% of the file AND 500 MB) and when no agent turn is active; otherwise look again next night.
// VACUUM rewrites the whole file and cannot be safely interrupted, so it is never aborted. It is crash-safe:
// if the process dies mid-VACUUM, SQLite rolls back and the shrink is retried the next night.

import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { busyWith } from '../agent/agent-status.js';

const logger = createLogger('vault-disk-reclaim');

// VACUUM stops the whole server while it runs, and SQLite reuses free pages anyway.
const VACUUM_FREELIST_RATIO = 0.10;
const VACUUM_MIN_FREE_BYTES = 500 * 1024 * 1024;

/** Nightly entry point: VACUUMs when worthwhile and safe. Synchronous. */
export function reclaimVaultArchiveSpace(): void {
  const db = getDb();
  const pageSize = db.pragma('page_size', { simple: true }) as number;
  const fileBytesBefore = (db.pragma('page_count', { simple: true }) as number) * pageSize;

  // VACUUM when worthwhile and safe.
  try {
    const pageCount = db.pragma('page_count', { simple: true }) as number;
    const freelist = db.pragma('freelist_count', { simple: true }) as number;
    const freelistRatio = pageCount > 0 ? freelist / pageCount : 0;

    if (freelistRatio <= VACUUM_FREELIST_RATIO || freelist * pageSize < VACUUM_MIN_FREE_BYTES) {
      logger.info('Vault disk reclaim: VACUUM not needed', { freelist, pageCount, ratio: freelistRatio });
      return;
    }

    const busy = busyWith();
    if (busy.length > 0) {
      logger.warn('Vault disk reclaim: VACUUM needed but skipped (platform busy), retrying next night', {
        busy, freelist, pageCount,
      });
      return;
    }

    const fileGB = (pageCount * pageSize) / (1024 * 1024 * 1024);
    // Rough SSD estimate, logged so an operator watching a big first-run cleanup expects the duration.
    const estSecondsLow = Math.max(1, Math.round(fileGB * 5));
    const estSecondsHigh = Math.max(5, Math.round(fileGB * 30));
    logger.warn('Vault disk reclaim: starting VACUUM (this rewrites the whole DB file and cannot be interrupted mid-way; if the process dies, SQLite rolls back and the shrink is retried next night)', {
      fileSizeGB: Number(fileGB.toFixed(2)),
      freelistPages: freelist,
      expectedDurationSeconds: `${estSecondsLow}-${estSecondsHigh}`,
    });

    const activityId = `maintenance_vacuum_${Date.now()}`;
    const startedAt = new Date().toISOString();
    // Reuses the 'compaction' kind so no dashboard/shared type changes are needed.
    broadcast({
      type: 'engine:activity',
      data: { id: activityId, kind: 'compaction', agentId: null, label: 'Nightly maintenance: reclaiming disk space', startedAt, phase: 'start' },
    });

    const t0 = Date.now();
    try {
      db.exec('VACUUM');
      // Fold the WAL back into the main file and truncate it, so the on-disk
      // footprint after the nightly shrink is the real one.
      try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* best effort */ }
      const afterPages = db.pragma('page_count', { simple: true }) as number;
      const fileBytesAfter = afterPages * pageSize;
      logger.warn('Vault disk reclaim: VACUUM complete', {
        seconds: Math.round((Date.now() - t0) / 1000),
        fileSizeBeforeMB: Math.round(fileBytesBefore / (1024 * 1024)),
        fileSizeAfterMB: Math.round(fileBytesAfter / (1024 * 1024)),
        reclaimedMB: Math.round((fileBytesBefore - fileBytesAfter) / (1024 * 1024)),
      });
    } finally {
      broadcast({
        type: 'engine:activity',
        data: { id: activityId, kind: 'compaction', agentId: null, label: 'Nightly maintenance: reclaiming disk space', startedAt, phase: 'end' },
      });
    }
  } catch (err) {
    logger.error('Vault disk reclaim: VACUUM failed (will retry next night)', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
