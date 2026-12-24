// The rules that decide which memories fade, are unpinned or are hidden: no model and no agent in them.

import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { obligationVerdict } from '../work/obligation-memory.js';
import { sqlUtcStamp, restoreCleanupHidesOnce } from './store.js';

const logger = createLogger('vault-dreaming');

// Only a hide stamps updated_at; the confidence step keeps its own time in last_decayed_at.
export function runEngineMaintenance(): { pruned: number; decayed: number; unpinned: number; agedOut: number } {
  restoreCleanupHidesOnce((content) => obligationVerdict(content).kind === 'closed');
  const db = getDb();
  let pruned = 0;

  // Entries with confidence < 0.1 are marked obsolete, never deleted: hidden from search and recall, kept in
  // the database and listed under Recently hidden.
  const fadedOut = db.prepare(
    'UPDATE vault_entries SET is_obsolete = 1, updated_at = datetime(\'now\') WHERE confidence < 0.1 AND is_obsolete = 0 AND is_pinned = 0 AND is_permanent = 0'
  ).run();
  pruned += fadedOut.changes;

  // Mark obsolete: confidence < 0.5, never retrieved, older than 7 days
  const sevenDaysAgo = sqlUtcStamp(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));
  const lowConfidence = db.prepare(
    'UPDATE vault_entries SET is_obsolete = 1, updated_at = datetime(\'now\') WHERE confidence < 0.5 AND retrieval_count = 0 AND created_at < ? AND is_obsolete = 0 AND is_pinned = 0 AND is_permanent = 0'
  ).run(sevenDaysAgo);
  pruned += lowConfidence.changes;

  // Decay confidence: not retrieved in 30 days, not pinned, not permanent; at most one step per 30 days
  // (last_decayed_at)
  const thirtyDaysAgo = sqlUtcStamp(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
  const decayResult = db.prepare(`
    UPDATE vault_entries SET confidence = MAX(0, confidence - 0.1),
      last_decayed_at = ?
    WHERE is_obsolete = 0 AND is_pinned = 0 AND is_permanent = 0
      AND (last_retrieved_at IS NULL OR last_retrieved_at < ?)
      AND created_at < ?
      AND (last_decayed_at IS NULL OR last_decayed_at < ?)
  `).run(sqlUtcStamp(new Date()), thirtyDaysAgo, thirtyDaysAgo, thirtyDaysAgo);

  // Pinning audit: unpin entries pinned 60+ days and not retrieved in the last 60 days; permanent entries
  // are exempt.
  const sixtyDaysAgo = sqlUtcStamp(new Date(Date.now() - 60 * 24 * 60 * 60 * 1000));
  const unpinResult = db.prepare(`
    UPDATE vault_entries SET is_pinned = 0
    WHERE is_pinned = 1 AND is_permanent = 0 AND is_obsolete = 0
      AND created_at < ?
      AND (last_retrieved_at IS NULL OR last_retrieved_at < ?)
  `).run(sixtyDaysAgo, sixtyDaysAgo);

  // Age-out: not pinned, not permanent, never retrieved, older than 180 days. Marked obsolete, not deleted:
  // hidden from search and recall, kept in the database and listed under Recently hidden.
  const oneEightyDaysAgo = sqlUtcStamp(new Date(Date.now() - 180 * 24 * 60 * 60 * 1000));
  const agedOutResult = db.prepare(`
    UPDATE vault_entries SET is_obsolete = 1, updated_at = datetime('now')
    WHERE is_obsolete = 0 AND is_pinned = 0 AND is_permanent = 0
      AND retrieval_count = 0
      AND created_at < ?
  `).run(oneEightyDaysAgo);

  if (pruned > 0) logger.info(`Engine maintenance: pruned ${pruned} low-value vault entries`);
  if (decayResult.changes > 0) logger.info(`Engine maintenance: decayed confidence on ${decayResult.changes} entries`);
  if (unpinResult.changes > 0) logger.info(`Engine maintenance: auto-unpinned ${unpinResult.changes} stale entries (pinned but not retrieved in 60 days)`);
  if (agedOutResult.changes > 0) logger.info(`Engine maintenance: aged out ${agedOutResult.changes} cold entries (never retrieved in 180 days)`);

  return {
    pruned,
    decayed: decayResult.changes,
    unpinned: unpinResult.changes,
    agedOut: agedOutResult.changes,
  };
}
