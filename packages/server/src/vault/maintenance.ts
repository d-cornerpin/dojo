// Vault maintenance, the dreaming cycle: wakes the Dreamer to process vault conversations, extract
// knowledge and maintain the vault. Engine-level pruning runs first.

import { getDb } from '../db/connection.js';
import { setConfigValue } from '../config/config-value.js';
import { roleModelId } from '../agent/model-switch.js';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { getAgentRuntime } from '../agent/runtime.js';
import { activeRuns } from '../agent/shared-state.js';
import { rehomeUnclaimedEngineEvents } from '../agent/v2/counterparty.js';
import {
  getPrimaryAgentId,
  getDreamerAgentId,
  isSetupCompleted,
} from '../config/platform.js';
import { settingsPath, type Message } from '@dojo/shared';
import { insertMessageIfAbsent } from '../memory/message-store.js';
import { v4 as uuidv4 } from 'uuid';
import { ensureDreamerAgentRunning } from './dreamer-agent.js';
import { getVaultStats } from './store.js';
import { runEngineMaintenance } from './memory-fading.js';
import { createDreamReport, getLatestDreamReport } from './dream-reports.js';
import {
  getConversation,
  getUnprocessedConversations,
  incrementArchiveAttempt,
  markArchivePoisoned,
  takeWithdrawnArchives,
  getUnprocessedConversationById,
  type VaultConversation,
} from './archive-store.js';
import { classifyTrivial, batchBudgetTokens, batchArchives, buildDreamerCycleMessage, type DreamBatch } from './dream-batches.js';
import { buildRoughTasksBatch, lessonsCensusSince, advanceLessonsCensus } from './rough-tasks-batch.js';
import { nextDailyRunDelayMs } from '../config/clock-time.js';
import { beginFillerPass } from './filler.js';
import { settleFiller } from '../memory/shape-judgment.js';
import { sqlTimeMs } from '../work/done/proof-kinds.js';
import { recapSince } from '../work/recap.js';

const logger = createLogger('vault-dreaming');

// Do not re-arm the continuation sweep on a batch woken within this window, so a slow live batch is never
// double-woken. Set on every wake in wakeupDreamer, the single choke point.
const DREAMER_CONTINUATION_QUIET_MS = 30 * 60 * 1000;
let lastDreamerWakeMs = 0;


export function getDreamingConfig(): { modelId: string | null; dreamTime: string } {
  const db = getDb();

  const timeRow = db.prepare("SELECT value FROM config WHERE key = 'dreaming_time'").get() as { value: string } | undefined;

  return {
    modelId: roleModelId('dreaming_model_id'),
    dreamTime: timeRow?.value ?? '03:00',
  };
}

export function setDreamingConfig(config: { modelId?: string; dreamTime?: string }): void {
  if (config.modelId !== undefined) setConfigValue('dreaming_model_id', config.modelId);
  if (config.dreamTime !== undefined) setConfigValue('dreaming_time', config.dreamTime);
}

// DB-persisted flag (config table, so it survives a restart) that a NIGHTLY dream cycle is draining
// archives. Set when runDreamingCycle commits to waking the first batch; cleared in finalizeDreamCycle
// (rich-state and resumed paths). Dreamer cycles are once per night: the mid-day continuation sweep only
// recovers a STALLED nightly cycle and proceeds only while this marker is open, so daytime archives wait
// for tonight's window. runDreamingCycle sets it fresh each night, which heals a leaked marker.
const DREAM_CYCLE_OPEN_KEY = 'dream_cycle_open';

// Exported for dream-cycle-marker.test.ts and diagnostics.
export function isDreamCycleOpen(): boolean {
  const db = getDb();
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(DREAM_CYCLE_OPEN_KEY) as
    | { value: string }
    | undefined;
  return row?.value === '1';
}

export function setDreamCycleOpen(open: boolean): void {
  setConfigValue(DREAM_CYCLE_OPEN_KEY, open ? '1' : '0');
}


function wakeupDreamer(cycleMessage: string): void {
  const db = getDb();
  const dreamerId = getDreamerAgentId();

  // Fresh-start reset: each batch message is self-contained, so the session starts again and carried-over
  // messages leave the view. Its summaries stay, as every agent's do across a reset.
  const boundary = new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, '');
  db.prepare("UPDATE agents SET session_started_at = ?, updated_at = ?, config = json_remove(COALESCE(config, '{}'), '$.scratchpad') WHERE id = ?")
    .run(boundary, boundary, dreamerId);

  // Like the other reset paths, carry any fired-but-undelivered engine event across the boundary (a no-op
  // for the Dreamer, kept so every reset site is consistent).
  rehomeUnclaimedEngineEvents(dreamerId, boundary);

  // Forget the per-session scratch (fire-and-forget, best effort; this function is sync). A no-op for a
  // service agent, called so the five doors give one answer (see `agent/session-forget.ts`).
  void import('../agent/session-forget.js').then(({ forgetSessionScratch }) => forgetSessionScratch(dreamerId));

  logger.debug('Dreamer session reset for fresh context', { dreamerId });

  const msgId = uuidv4();
  // The cycle message is a plain role='user' row on the OWNER lane (origin_kind NULL), not an engine event:
  // the assembler lifts engine-origin user rows out of the live tail into the EVENTS lane
  // (memory/assembler.ts), which would divert the Dreamer's batch input. Cycle scoping is handled on the
  // trigger side by the isDreamerAgent skips in loop.ts.
  insertMessageIfAbsent({ id: msgId, agentId: dreamerId, role: 'user', content: cycleMessage });

  broadcast({
    type: 'chat:message',
    agentId: dreamerId,
    message: {
      id: msgId,
      agentId: dreamerId,
      role: 'user' as Message['role'],
      content: cycleMessage,
      tokenCount: null,
      modelId: null,
      cost: null,
      latencyMs: null,
      createdAt: new Date().toISOString(),
    },
  });

  // Single wake choke point: record when a batch was last handed to the Dreamer (see
  // DREAMER_CONTINUATION_QUIET_MS).
  lastDreamerWakeMs = Date.now();

  const runtime = getAgentRuntime();
  runtime.handleMessage(dreamerId, cycleMessage).catch(err => {
    logger.error('Dreamer cycle failed', {
      error: err instanceof Error ? err.message : String(err),
    }, dreamerId);
  });
}


/** Why a call woke no batch, in the words its caller says. */
export const DREAM_SKIPPED = {
  no_model: { error: true, text: `Dream cycle did not start: the Dreamer has no model. Choose one in ${settingsPath('sensei')}.` },
  no_primary: { error: true, text: 'Dream cycle did not start: the primary agent is missing.' },
  no_archives: { error: false, text: 'No unprocessed conversation archives, nothing for the Dreamer to do right now.' },
  all_trivial: { error: false, text: 'Nothing worth keeping in the waiting conversations, so the Dreamer was not woken.' },
  already_running: { error: false, text: 'A dream cycle is already running, so no new one was started.' },
} as const;

export async function runDreamingCycle(): Promise<{ dreamerId: string | null; reason?: keyof typeof DREAM_SKIPPED }> {
  const config = getDreamingConfig();

  // The technique-distillation engine pass rides the same nightly cadence (constraints in
  // techniques/distillation.ts). Deliberately not a Dreamer handoff: candidates go from the tracker's
  // outcome record straight to the Trainer.
  try {
    const { runDistillationCycle } = await import('../techniques/distillation.js');
    await runDistillationCycle();
  } catch (err) {
    logger.warn('Technique distillation pass failed (non-fatal to dreaming)', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const modelId = roleModelId('dreaming_model_id');
  if (!modelId) {
    logger.warn('No model available for dreaming cycle');
    return { dreamerId: null, reason: 'no_model' };
  }

  const primaryId = getPrimaryAgentId();
  if (!primaryId) {
    logger.warn('No primary agent found, cannot spawn Dreamer');
    return { dreamerId: null, reason: 'no_primary' };
  }

  const maintenance = runEngineMaintenance();
  logger.info('Engine maintenance complete', maintenance);

  const allUnprocessed = getUnprocessedConversations();
  if (allUnprocessed.length === 0) {
    logger.info('No unprocessed conversation archives, skipping Dreamer spawn');
    broadcast({ type: 'dream:complete', data: { skipped: true, reason: 'no_archives', ...maintenance } });
    return { dreamerId: null, reason: 'no_archives' };
  }

  // Engine-side triage: auto-skip archives not worth a model token (tiny conversations, platform-noise-only).
  const { markConversationProcessed } = await import('./archive-store.js');
  const unprocessed: VaultConversation[] = [];
  let autoSkipped = 0;
  beginFillerPass();
  for (const conv of allUnprocessed) {
    const reason = classifyTrivial(conv);
    if (reason) {
      markConversationProcessed(conv.id);
      autoSkipped++;
      logger.debug('Auto-skipped trivial archive', { archiveId: conv.id, reason });
    } else {
      unprocessed.push(conv);
    }
  }
  await settleFiller(getDreamerAgentId());
  if (autoSkipped > 0) {
    logger.info(`Engine triage: auto-skipped ${autoSkipped} trivial archives, ${unprocessed.length} remain for the Dreamer`);
  }
  if (unprocessed.length === 0) {
    logger.info('No archives left after engine triage, Dreamer cycle skipped');
    broadcast({ type: 'dream:complete', data: { skipped: true, reason: 'all_trivial', autoSkipped, ...maintenance } });
    return { dreamerId: null, reason: 'all_trivial' };
  }

  const db = getDb();
  const modelRow = db.prepare('SELECT context_window FROM models WHERE id = ?').get(modelId) as { context_window: number } | undefined;
  const contextWindow = modelRow?.context_window ?? 32000; // conservative default

  const batches = batchArchives(asTheyStand(unprocessed), contextWindow);
  // After the archives. The lessons are owed until the Dreamer completes their batch, so the window holds till then.
  let lessonsOwed = true;
  try {
    // A held window reaches a week back at most, so a batch that keeps failing does not grow for ever.
    const since = Math.max(lessonsCensusSince(), Date.now() - 7 * 24 * 60 * 60 * 1000);
    const rough = buildRoughTasksBatch(since, batchBudgetTokens(contextWindow));
    if (rough) batches.push(rough);
    lessonsOwed = rough !== null;
  } catch (err) {
    logger.warn('rough-tasks batch could not be built', { error: err instanceof Error ? err.message : String(err) });
  }

  logger.info(`Waking Dreamer to process ${unprocessed.length} archives in ${batches.length} batch(es)`, {
    modelId,
    contextWindow,
    batches: batches.length,
  });

  const stats = getVaultStats();

  // Wake the Dreamer for the first batch; later batches advance after each complete_task via
  // markDreamerArchivesProcessed.
  const firstBatch = batches[0];
  if (!firstBatch) {
    logger.warn('No valid archive batches to process');
    return { dreamerId: null, reason: 'all_trivial' };
  }

  ensureDreamerAgentRunning();

  const dreamerId = getDreamerAgentId();
  const dreamerStatus = (db.prepare('SELECT status FROM agents WHERE id = ?').get(dreamerId) as { status: string } | undefined)?.status;
  // A stale `working` row is reset by the runtime's 5-minute sweep; a working Dreamer means a batch in flight.
  if (dreamerStatus === 'working') {
    logger.warn('Dreamer is already running, skipping cycle', { dreamerId, liveInProcess: activeRuns.has(dreamerId) });
    return { dreamerId, reason: 'already_running' };
  }

  // Store the remaining batches plus the cycle-reporting state used to write one dream_reports row at the
  // final batch.
  pendingBatches.set(primaryId, {
    batches,
    currentIndex: 0,
    config,
    primaryId,
    modelId,
    stats,
    cycleStartedAtMs: Date.now(),
    lessonsOwed,
    archivesProcessedThisCycle: 0,
    autoSkippedThisCycle: autoSkipped,
    totalArchivesAtStart: allUnprocessed.length,
    maintenanceAtStart: maintenance,
    vaultStatsBefore: stats,
  });

  assignBatch(dreamerId, firstBatch);

  const cycleMessage = buildDreamerCycleMessage(firstBatch.text, 0, batches.length, stats, unprocessed);

  // A nightly cycle is committing to a drain: open the cycle-in-flight marker (cleared at finalize).
  // Setting it here, reached only via runDreamingCycle, also heals a marker leaked by a crashed finalize.
  setDreamCycleOpen(true);

  wakeupDreamer(cycleMessage);

  logger.info('Dreamer agent woken', {
    dreamerId,
    batch: `1/${batches.length}`,
    archivesInBatch: firstBatch.ids.length,
    totalArchives: unprocessed.length,
  });

  return { dreamerId };
}


// Puts a batch on the Dreamer's record for the completion handler. json(?) keeps the values JSON: without it
// json_set stores a string, and the reader would mark nothing processed.
function assignBatch(dreamerId: string, batch: DreamBatch): void {
  getDb().prepare(`
    UPDATE agents SET config = json_set(COALESCE(config, '{}'), '$.dreamerArchiveIds', json(?), '$.dreamerArchivePartial', json(?))
    WHERE id = ?
  `).run(JSON.stringify(batch.ids), JSON.stringify(batch.partial === true), dreamerId);
}

// Drops the queued batches after the current one that hold any of these archives (a split archive's other parts).
function dropLaterParts(state: PendingBatchState, ids: readonly string[]): void {
  state.batches = state.batches.filter((b, i) => i <= state.currentIndex || !b.ids.some((id) => ids.includes(id)));
}

// Takes the archives discarded or cut since last asked and drops the queued batches made from them.
function dropWithdrawnBatches(): string[] {
  const ids = takeWithdrawnArchives();
  for (const state of pendingBatches.values()) dropLaterParts(state, ids);
  return ids;
}

// Copies read before a wait, as they are now: one discarded or cut meanwhile is read again, or left out.
function asTheyStand(read: VaultConversation[]): VaultConversation[] {
  const withdrawn = dropWithdrawnBatches();
  return read.flatMap((c) => (withdrawn.includes(c.id) ? getUnprocessedConversationById(c.id) ?? [] : [c]));
}

interface PendingBatchState {
  batches: DreamBatch[];
  currentIndex: number;
  config: ReturnType<typeof getDreamingConfig>;
  primaryId: string;
  modelId: string;
  stats: ReturnType<typeof getVaultStats>;
  // Rebuilt after a restart: the ROUGH TASKS batch was lost with the old state.
  resumed?: boolean;
  // Tasks went badly and the Dreamer has not completed their batch: the lessons window stays where it is.
  lessonsOwed?: boolean;
  // Context-overflow recoveries applied to the current batch; reset on advance, capped at MAX_RECOVERY_DEPTH.
  recoveryDepth?: number;

  // Cycle-level reporting state, used by writeDreamReportForCycle when the final batch completes.
  cycleStartedAtMs: number;
  archivesProcessedThisCycle: number;
  autoSkippedThisCycle: number;
  totalArchivesAtStart: number;
  maintenanceAtStart: { pruned: number; decayed: number; unpinned: number; agedOut: number };
  vaultStatsBefore: ReturnType<typeof getVaultStats>;
}

const MAX_RECOVERY_DEPTH = 3;

// How many terminal-but-not-'complete' Dreamer passes an archive may take before it is poisoned (parked and
// escalated) instead of retried forever. Context-overflow has its own recovery path
// (recoverDreamerFromContextOverflow).
const MAX_DREAM_ATTEMPTS = 3;

const pendingBatches = new Map<string, PendingBatchState>();

// What happened since the previous report, read before the new one is written; null without one.
function recapSentence(): string | null {
  const previous = getLatestDreamReport();
  return previous ? recapSince(sqlTimeMs(previous.createdAt)) : null;
}

// Writes the dream_reports row for the cycle, when the final batch completes or a cycle is force-finalized
// on abort.
function writeDreamReportForCycle(state: PendingBatchState, outcome: 'complete' | 'aborted'): void {
  try {
    const after = getVaultStats();
    const before = state.vaultStatsBefore;
    const change = after.totalEntries - before.totalEntries;
    const memoriesExtracted = Math.max(0, change);
    const durationMs = Date.now() - state.cycleStartedAtMs;
    const sentence = recapSentence();

    const reportText = [
      ...(sentence ? [sentence] : []),
      `Dream cycle ${outcome}, ${state.archivesProcessedThisCycle}/${state.totalArchivesAtStart} archives processed by the Dreamer (${state.autoSkippedThisCycle} auto-skipped as trivial before the model was involved).`,
      `Vault entries: ${before.totalEntries} → ${after.totalEntries} (${change >= 0 ? '+' : ''}${change}).`,
      `Pinned: ${before.pinnedCount} → ${after.pinnedCount}. Permanent: ${before.permanentCount} → ${after.permanentCount}.`,
      `Engine maintenance: pruned ${state.maintenanceAtStart.pruned}, decayed ${state.maintenanceAtStart.decayed}, unpinned ${state.maintenanceAtStart.unpinned}, aged-out ${state.maintenanceAtStart.agedOut}.`,
      `Batches: ${state.batches.length}. Duration: ${Math.round(durationMs / 1000)}s.`,
    ].join('\n');

    createDreamReport({
      archivesProcessed: state.archivesProcessedThisCycle,
      memoriesExtracted,
      techniquesFound: 0, // Dreamer does not hand off to the Trainer
      duplicatesMerged: 0,
      contradictionsResolved: 0,
      entriesPruned: state.maintenanceAtStart.pruned,
      entriesConsolidated: 0,
      totalEntries: after.totalEntries,
      pinnedCount: after.pinnedCount,
      permanentCount: after.permanentCount,
      reportText,
      modelId: state.modelId,
      durationMs,
    });

    logger.info('Dream report written', {
      outcome,
      archivesProcessed: state.archivesProcessedThisCycle,
      memoriesExtracted,
      durationMs,
    });
  } catch (err) {
    logger.warn('Failed to write dream report', { error: err instanceof Error ? err.message : String(err) });
  }
}

// Finalizes a cycle: writes the report, tears down the in-memory state and broadcasts completion. `state`
// is null when the counters were lost to a mid-cycle restart; a minimal labeled report is written instead
// of the rich one.
async function finalizeDreamCycle(primaryId: string, state: PendingBatchState | null): Promise<void> {
  if (state) {
    writeDreamReportForCycle(state, 'complete');
  } else {
    writeResumedDreamReport();
  }

  // The cycle is recorded to dream_reports (the Dreams tab); each batch's own result reached the main agent as a
  // notice at complete_task (`agent/spawner.ts`).

  // A resumed cycle never read the rough tasks, so the next night looks back over the same window.
  if (state && !state.resumed && !state.lessonsOwed) advanceLessonsCensus(state.cycleStartedAtMs);
  pendingBatches.delete(primaryId);
  // The drain is finished: close the cycle-in-flight marker. Reached from both the in-memory-state and the
  // resumed-after-restart (state === null) paths.
  setDreamCycleOpen(false);
  logger.info('All Dreamer batches complete', { totalBatches: state?.batches.length ?? 'resumed' });
  broadcast({ type: 'dream:complete', data: { batches: state?.batches.length ?? 0 } });
}

// Minimal dream report for a mid-cycle restart that wiped the in-memory counters: per-archive totals are
// unknown, so they are recorded as 0 and the reportText says so rather than fabricating a number.
function writeResumedDreamReport(): void {
  try {
    const after = getVaultStats();
    const config = getDreamingConfig();
    const sentence = recapSentence();
    createDreamReport({
      archivesProcessed: 0,
      memoriesExtracted: 0,
      techniquesFound: 0,
      duplicatesMerged: 0,
      contradictionsResolved: 0,
      entriesPruned: 0,
      entriesConsolidated: 0,
      totalEntries: after.totalEntries,
      pinnedCount: after.pinnedCount,
      permanentCount: after.permanentCount,
      reportText: (sentence ? `${sentence}\n` : '') +
        'Dream cycle finished after a mid-cycle restart. The in-memory cycle counters were lost, so per-archive totals are not available; the remaining archives were filed by the stateless DB-driven continuation.',
      modelId: config.modelId ?? undefined,
    });
    logger.info('Resumed dream report written (post-restart continuation)');
  } catch (err) {
    logger.warn('Failed to write resumed dream report', { error: err instanceof Error ? err.message : String(err) });
  }
}

// Stateless continuation: re-derives the next batch from the DB (remaining is_processed=0 AND poisoned=0
// archives) rather than the in-memory pendingBatches map, so a lost map (reload, crash, restart) never
// abandons a multi-batch cycle. Returns true if a batch was woken, false if nothing remains (the caller
// finalizes).
async function wakeNextBatchFromDb(primaryId: string, state: PendingBatchState | null): Promise<boolean> {
  const db = getDb();

  // Only the first batch (with the rest of its archive's parts) is used per call, so never load the whole
  // queue's message blobs: that freezes the event loop. Walk the metadata ASC and load content per row,
  // collecting non-trivial rows until their raw token_count passes 2x the context window (a guaranteed
  // superset of batches[0]); batch composition is unchanged.
  const { markConversationProcessed, getUnprocessedConversationMeta } = await import('./archive-store.js');
  const queueMeta = getUnprocessedConversationMeta();
  if (queueMeta.length === 0) return false;

  const modelId = state?.modelId ?? roleModelId('dreaming_model_id');
  if (!modelId) {
    logger.warn('No model available to continue dream cycle from DB');
    return false;
  }
  const modelRow = db.prepare('SELECT context_window FROM models WHERE id = ?').get(modelId) as
    | { context_window: number } | undefined;
  const contextWindow = modelRow?.context_window ?? 32000;

  // Bounded per-row load: trivial rows are marked processed; non-trivial rows are collected up to the
  // superset bound.
  const remaining: VaultConversation[] = [];
  let subsetTokens = 0;
  beginFillerPass();
  for (const meta of queueMeta) {
    if (subsetTokens > contextWindow * 2 && remaining.length > 0) break;
    const conv = getUnprocessedConversationById(meta.id);
    if (!conv) continue;
    const reason = classifyTrivial(conv);
    if (reason) {
      markConversationProcessed(conv.id);
      logger.debug('Auto-skipped trivial archive during continuation', { archiveId: conv.id, reason });
      continue;
    }
    remaining.push(conv);
    subsetTokens += Math.max(1, meta.tokenCount);
  }
  await settleFiller(getDreamerAgentId());
  if (remaining.length === 0) return false;

  const batches = batchArchives(asTheyStand(remaining), contextWindow);
  // Every part of a split archive is queued: only its last part marks it processed.
  const run = batches.slice(0, batches.findIndex((b) => !b.partial) + 1);
  const batch = run[0];
  if (!batch) return false;

  const dreamerId = getDreamerAgentId();
  assignBatch(dreamerId, batch);

  const stats = state?.stats ?? getVaultStats();

  // Keep the in-memory state coherent: append the freshly derived batches if the precomputed ones are
  // exhausted, or rebuild a minimal state after a restart (its report is the labeled partial above).
  if (state) {
    state.currentIndex = state.batches.length;
    state.batches.push(...run);
    state.recoveryDepth = 0;
  } else {
    const config = getDreamingConfig();
    pendingBatches.set(primaryId, {
      batches: run,
      resumed: true,
      currentIndex: 0,
      config,
      primaryId,
      modelId,
      stats,
      recoveryDepth: 0,
      cycleStartedAtMs: Date.now(),
      archivesProcessedThisCycle: 0,
      autoSkippedThisCycle: 0,
      totalArchivesAtStart: queueMeta.length,
      maintenanceAtStart: { pruned: 0, decayed: 0, unpinned: 0, agedOut: 0 },
      vaultStatsBefore: stats,
    });
  }

  // batchIndex 0 / totalBatches 1 keeps the "batch X of N" note off (N is not known statelessly).
  const cycleMessage = buildDreamerCycleMessage(
    batch.text, 0, 1, stats, [],
  );
  wakeupDreamer(cycleMessage);
  logger.info('Dreamer woken for next batch (stateless DB continuation)', {
    dreamerId, archivesInBatch: batch.ids.length, remaining: queueMeta.length, resumedAfterRestart: !state,
  });
  return true;
}

// After the Dreamer completes a batch, advance the cycle: through the precomputed in-memory batches while
// they remain (also the context-overflow recovery's sub-batches), else re-derive the next batch from the
// DB. Finalize only when the DB says nothing remains.
export async function spawnNextDreamerBatch(primaryId: string): Promise<void> {
  const state = pendingBatches.get(primaryId);
  // A queued batch made from a copy since discarded or cut is dropped; the DB path batches what is left of it.
  dropWithdrawnBatches();

  // Path 1: in-memory fast path.
  if (state && state.currentIndex + 1 < state.batches.length) {
    const previousIds = state.batches[state.currentIndex]?.ids ?? [];
    const nextIndex = state.currentIndex + 1;
    state.currentIndex = nextIndex;
    const batch = state.batches[nextIndex];
    // Another part of the same archive keeps its overflow count, so a part that never fits runs out of splits.
    if (!batch.ids.some((id) => previousIds.includes(id))) state.recoveryDepth = 0;

    logger.info(`Injecting next Dreamer batch ${nextIndex + 1}/${state.batches.length}`, {
      archivesInBatch: batch.ids.length,
    });

    try {
      const dreamerId = getDreamerAgentId();

      assignBatch(dreamerId, batch);

      const nextCycleMessage = batch.verbatim ? batch.text : buildDreamerCycleMessage(
        batch.text,
        nextIndex,
        state.batches.length,
        state.stats,
        [],
      );

      wakeupDreamer(nextCycleMessage);

      logger.info('Dreamer woken for next batch', {
        dreamerId,
        batch: `${nextIndex + 1}/${state.batches.length}`,
      });
    } catch (err) {
      logger.error('Failed to wake Dreamer for next batch', {
        error: err instanceof Error ? err.message : String(err),
        batch: `${nextIndex + 1}/${state.batches.length}`,
      });
      pendingBatches.delete(primaryId);
    }
    return;
  }

  // Path 2: precomputed batches exhausted, or the map was lost (restart).
  const woke = await wakeNextBatchFromDb(primaryId, state ?? null);
  if (!woke) {
    await finalizeDreamCycle(primaryId, state ?? null);
  }
}


// Called when the Dreamer ends a batch on ANY terminal status, and by the continuation sweep with 'stalled' for a
// batch it re-sends. 'complete': every assigned archive is marked
// processed. 'blocked'/'fallen': the batch was NOT distilled, so never mark it processed; bump each
// archive's attempt counter and poison any that reached MAX_DREAM_ATTEMPTS (surfaced via the DREAM_POISONED
// diagnostic). Either way the cycle advances (spawnNextDreamerBatch). dreamerAgentId may be the permanent
// 'dreamer' ID or a legacy temporary agent ID.
export function markDreamerArchivesProcessed(
  dreamerAgentId: string,
  status: 'complete' | 'fallen' | 'blocked' | 'stalled' = 'complete',
): void {
  const db = getDb();

  // The permanent Dreamer's archive IDs are on the fixed Dreamer record; a legacy temporary agent falls
  // back to its ID.
  const permanentDreamerId = getDreamerAgentId();
  const lookupId = dreamerAgentId === permanentDreamerId ? permanentDreamerId : dreamerAgentId;

  const agent = db.prepare('SELECT config, parent_agent FROM agents WHERE id = ?').get(lookupId) as
    | { config: string; parent_agent: string | null }
    | undefined;
  if (!agent) return;

  try {
    const config = JSON.parse(agent.config || '{}');
    let archiveIds = config.dreamerArchiveIds as string[] | string | undefined;

    // Guard for a legacy shape: dreamerArchiveIds was once stored AS A STRING (json_set without json());
    // parse it back into an array, else the loop iterates characters and marks zero rows.
    if (typeof archiveIds === 'string') {
      try {
        const parsed = JSON.parse(archiveIds);
        if (Array.isArray(parsed)) {
          archiveIds = parsed as string[];
          logger.warn('Recovered legacy string-encoded dreamerArchiveIds, parsing as JSON', { dreamerAgentId, count: archiveIds.length });
        } else {
          logger.error('dreamerArchiveIds is a string but not a JSON array, refusing to iterate as chars', { dreamerAgentId });
          return;
        }
      } catch {
        logger.error('dreamerArchiveIds is a string but not valid JSON, refusing to iterate as chars', { dreamerAgentId });
        return;
      }
    }

    const primaryId = agent.parent_agent;

    if (!Array.isArray(archiveIds) || archiveIds.length === 0) {
      // No batch attribution on the record (a restart may have cleared config): still continue the cycle
      // from the DB.
      if (primaryId) {
        const cycle = pendingBatches.get(primaryId);
        if (status === 'complete' && cycle?.batches[cycle.currentIndex]?.verbatim) cycle.lessonsOwed = false;
        spawnNextDreamerBatch(primaryId).catch(err => {
          logger.error('Failed to advance Dreamer to next batch', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
      return;
    }

    const state = primaryId ? pendingBatches.get(primaryId) : undefined;
    let distilled = 0;
    if (status === 'complete') {
      // A part with more to come marks nothing: the archive's last part does.
      for (const id of config.dreamerArchivePartial ? [] : archiveIds) {
        if (typeof id !== 'string' || id.length < 8) continue; // sanity: archive IDs are uuids
        db.prepare("UPDATE vault_conversations SET is_processed = 1, processed_at = datetime('now') WHERE id = ?").run(id);
        distilled++;
      }
      logger.info(`Marked ${distilled} archives as processed after Dreamer completion`, { dreamerAgentId });
    } else {
      // A non-'complete' pass did NOT distill this batch: do not mark it processed; bump attempts and
      // poison at the cap. A split archive's other parts leave the queue, to be read again from the start.
      if (state) dropLaterParts(state, archiveIds);
      let poisonedNow = 0;
      for (const id of archiveIds) {
        if (typeof id !== 'string' || id.length < 8) continue;
        const attempts = incrementArchiveAttempt(id);
        if (attempts >= MAX_DREAM_ATTEMPTS) {
          markArchivePoisoned(
            id,
            `The Dreamer ended ${MAX_DREAM_ATTEMPTS} passes without filing this conversation (last outcome: ${status}).`,
          );
          poisonedNow++;
          logger.warn('Dreamer archive poisoned after repeated non-completion', {
            archiveId: id, attempts, status, dreamerAgentId,
          });
        }
      }
      logger.warn(
        `Dreamer batch ended '${status}' without completion; bumped attempts on ${archiveIds.length} archive(s), poisoned ${poisonedNow}`,
        { dreamerAgentId },
      );
    }

    // Bump the per-cycle counter: only 'complete' passes distill, a blocked/fallen pass contributes 0.
    if (primaryId) {
      if (state && distilled > 0) {
        state.archivesProcessedThisCycle += distilled;
      }
      spawnNextDreamerBatch(primaryId).catch(err => {
        logger.error('Failed to advance Dreamer to next batch', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  } catch (err) {
    logger.error('Failed to mark the Dreamer batch and advance the cycle', {
      error: err instanceof Error ? err.message : String(err),
    }, dreamerAgentId);
  }
}


// The predicate lives in a leaf the summary writer can import without this module's graph; re-exported for
// the cascade.
export { isContextOverflowError } from '../agent/context-overflow.js';

// Recovers the Dreamer when its batch hit a context-overflow error: re-batches the failed batch's archives
// with a halved token budget (and message-level splitting if one archive is the culprit), replaces it with
// the smaller sub-batches and re-wakes the Dreamer. Returns false when no further splitting is possible
// (the caller treats it as a hard error).
export async function recoverDreamerFromContextOverflow(
  dreamerAgentId: string,
  errorMessage: string,
): Promise<boolean> {
  if (dreamerAgentId !== getDreamerAgentId()) return false;

  const db = getDb();
  const dreamerRow = db.prepare('SELECT parent_agent FROM agents WHERE id = ?').get(dreamerAgentId) as
    | { parent_agent: string | null }
    | undefined;
  const primaryId = dreamerRow?.parent_agent;
  if (!primaryId) return false;

  const state = pendingBatches.get(primaryId);
  if (!state) {
    logger.warn('Context overflow detected but no pending batches, cannot recover', { dreamerAgentId });
    return false;
  }

  const currentBatch = state.batches[state.currentIndex];
  if (!currentBatch || currentBatch.ids.length === 0) return false;

  const depth = state.recoveryDepth ?? 0;
  if (depth >= MAX_RECOVERY_DEPTH) {
    logger.error('Context overflow recovery exhausted retries, giving up', {
      dreamerAgentId,
      depth,
      maxDepth: MAX_RECOVERY_DEPTH,
    });
    return false;
  }

  const archives: VaultConversation[] = [];
  for (const id of currentBatch.ids) {
    const conv = getConversation(id);
    if (conv) archives.push(conv);
  }
  if (archives.length === 0) return false;

  const modelRow = db.prepare('SELECT context_window FROM models WHERE id = ?').get(state.modelId) as
    | { context_window: number }
    | undefined;
  const originalWindow = modelRow?.context_window ?? 200000;

  // Each recovery halves the prior budget (window/2, /4, /8), so a pathological batch is caught on a later
  // attempt.
  const shrinkFactor = 1 / Math.pow(2, depth + 1);
  const shrunkWindow = Math.max(4000, Math.floor(originalWindow * shrinkFactor));

  let newBatches = batchArchives(archives, shrunkWindow);

  // If the archives still fit one batch (the real tokenizer is denser than the estimate), force a tighter
  // split.
  if (newBatches.length <= 1) {
    const tighter = Math.max(2000, Math.floor(shrunkWindow / 2));
    newBatches = batchArchives(archives, tighter);
  }

  if (newBatches.length <= 1) {
    logger.error('Context overflow recovery cannot split further', {
      dreamerAgentId,
      archiveIds: currentBatch.ids,
      originalWindow,
      shrunkWindow,
      depth,
    });
    return false;
  }

  state.recoveryDepth = depth + 1;

  // Replace the failed batch with the sub-batches; currentIndex now points at the first sub-batch.
  dropLaterParts(state, currentBatch.ids);
  state.batches.splice(state.currentIndex, 1, ...newBatches);

  logger.warn('Dreamer batch split for context overflow recovery', {
    dreamerAgentId,
    archiveCount: archives.length,
    newSubBatchCount: newBatches.length,
    originalWindow,
    shrunkWindow,
    recoveryDepth: state.recoveryDepth,
    error: errorMessage.slice(0, 200),
  });

  const nextBatch = state.batches[state.currentIndex];
  if (!nextBatch) return false;

  assignBatch(dreamerAgentId, nextBatch);

  const recoveryMessage = buildDreamerCycleMessage(
    nextBatch.text,
    state.currentIndex,
    state.batches.length,
    state.stats,
    [],
  );

  const noticedMessage = `[RECOVERY: The previous batch overflowed the model context. It was split into smaller pieces. Process this piece, then call complete_task to receive the next.]\n\n${recoveryMessage}`;

  wakeupDreamer(noticedMessage);

  return true;
}

// Nightly engine jobs run BEFORE the Dreamer is woken: the disk reclaim's VACUUM needs no agent turn
// active, which is guaranteed only at the top of the window. Each job is best-effort: a failure is logged,
// retried next night, and never blocks dreaming.
async function runNightlyEngineMaintenance(): Promise<void> {
  // Guarded VACUUM of the database file.
  try {
    const { reclaimVaultArchiveSpace } = await import('./disk-reclaim.js');
    reclaimVaultArchiveSpace();
  } catch (err) {
    logger.error('Nightly disk reclaim failed (will retry next night)', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Contaminated-summary rebuild (bounded batch; self-limiting once clean).
  try {
    const { runSummaryRebuildBatch } = await import('../memory/summary-rebuild.js');
    await runSummaryRebuildBatch();
  } catch (err) {
    logger.error('Nightly summary rebuild failed (will retry next night)', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}


// Re-arms the stateless DB-driven continuation when a batch advance was dropped (a Dreamer that died
// mid-cycle, a lost in-memory map). Only when dreaming is enabled and setup complete, non-poisoned
// non-trivial archives remain, the Dreamer is idle (not 'working', no live run) and no batch was woken
// within the quiet window. The re-send counts as a stalled pass (markDreamerArchivesProcessed), then advances. No timer
// of its own: it runs on the nightly scheduler tick and on the runtime's stuck-agent sweep.
export async function runDreamerContinuationSweep(): Promise<void> {
  try {
    if (!isSetupCompleted()) return;

    const primaryId = getPrimaryAgentId();
    if (!primaryId) return;

    // Cycle-in-flight gate: this sweep RECOVERS a stalled nightly cycle and must never START a drain for
    // daytime archives. Checked before any other work, so a closed marker costs one config read.
    if (!isDreamCycleOpen()) return;

    const dreamerId = getDreamerAgentId();
    if (activeRuns.has(dreamerId)) return; // a batch is live in this process
    const db = getDb();
    const row = db.prepare('SELECT status FROM agents WHERE id = ?').get(dreamerId) as { status: string } | undefined;
    if (row?.status === 'working') return; // mid-batch; a stale row is the runtime sweep's to reset

    // Marker open, Dreamer idle: non-trivial work must remain (trivial archives are left to normal triage).
    // If nothing non-trivial remains, a finalize crashed before clearing the marker: finalize now. This
    // runs on a 5-minute tick, so it must NEVER load the whole queue's message blobs: walk the metadata and
    // load ONE row at a time, stopping at the first non-trivial hit.
    const { getUnprocessedConversationMeta } = await import('./archive-store.js');
    const remainingMeta = getUnprocessedConversationMeta();
    let nonTrivialFound = false;
    for (const meta of remainingMeta) {
      const conv = getUnprocessedConversationById(meta.id);
      if (conv && classifyTrivial(conv) === null) { nonTrivialFound = true; break; }
    }
    if (!nonTrivialFound) {
      logger.warn('Dream cycle marker open but no non-trivial archives remain; finalizing leaked-open cycle', { dreamerId });
      await finalizeDreamCycle(primaryId, pendingBatches.get(primaryId) ?? null);
      return;
    }

    if (Date.now() - lastDreamerWakeMs < DREAMER_CONTINUATION_QUIET_MS) return; // a batch woke recently

    logger.warn('Dreamer continuation sweep: nightly cycle in flight with unprocessed archives and an idle Dreamer, re-arming batch continuation', {
      dreamerId,
      remaining: remainingMeta.length,
    });
    // A re-send counts as a pass that ended without filing its batch, so a batch is sent at most three times.
    markDreamerArchivesProcessed(dreamerId, 'stalled');
  } catch (err) {
    logger.warn('Dreamer continuation sweep failed (non-fatal)', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}


let dreamTimer: ReturnType<typeof setTimeout> | null = null;


export function scheduleDreamingCycle(): void {
  if (dreamTimer) {
    clearTimeout(dreamTimer);
    dreamTimer = null;
  }

  const config = getDreamingConfig();
  const now = new Date();
  const { delayMs, usedFallback } = nextDailyRunDelayMs(config.dreamTime, '03:00', now);
  if (usedFallback) {
    logger.warn('Invalid dreamTime text; falling back to 03:00', {
      dreamTime: config.dreamTime,
    });
  }

  const delay = delayMs;
  const next = new Date(now.getTime() + delay);

  logger.info('Dreaming cycle scheduled', {
    nextDream: next.toISOString(),
    delayMs: delay,
  });

  dreamTimer = setTimeout(async () => {
    // Engine maintenance first (idle window, see runNightlyEngineMaintenance).
    try {
      await runNightlyEngineMaintenance();
    } catch (err) {
      logger.error('Nightly engine maintenance failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    try {
      await runDreamingCycle();
    } catch (err) {
      logger.error('Dreaming cycle failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    // Safety net on the same tick: re-arm the continuation if archives are unprocessed with an idle Dreamer
    // (a no-op whenever the cycle just woke a batch).
    await runDreamerContinuationSweep();
    // Reschedule for next day
    scheduleDreamingCycle();
  }, delay);
}
