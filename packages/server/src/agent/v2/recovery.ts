// One entry point (recoverFromError) for every error path: recovery runs in code and only
// surrenders to the healer-handoff contract once every path fails. All side effects live here.

import { v4 as uuidv4 } from 'uuid';
import { OWNER_ALERT_DOJO_PREFIX, stripInboundChannelMarker } from '@dojo/shared';
import { tellAgentWhatDojoSent } from '../dojo-voice.js';
import { postAgentNotice } from '../agent-notice.js';
import { createLogger } from '../../logger.js';
import { markTurnDied } from './turn-record.js';
import { broadcast } from '../../gateway/ws.js';
import { getDb } from '../../db/connection.js';
import { insertMessageIfAbsent } from '../../memory/message-store.js';
import { getMessagesByIds } from '../../memory/store.js';
import { recordError, AgentError, pausedWords } from '../errors.js';
import { turnContext } from '../turn-context.js';
import { classifyRecoverableProviderError, classifyPlatformError, isEngineAssemblyFault, type RecoverableProviderErrorKind } from './classifiers/provider.js';
import type { Capability } from '../../services/capabilities.js';
import { classifyProviderError, neverConnected, type ProviderErrorFacts } from '../provider-error.js';
import { DECLARED_PATIENCE_EXCEEDED_CODE } from '../stream-patience.js';
import { compactionBrakeMsLeft, progressed } from '../../memory/compaction-brakes.js';
import type { CompactionResult } from '../../memory/compaction.js';
import { parkJob } from '../../work/job-continuation.js';
import { onLastTry } from '../../work/ask-settlement.js';
import { parkAfterForcedPass, parkUntilCompactionLands } from './full-context-wait.js';
import {
  recoveryRunStreak,
  MAX_INLOOP_RECOVERIES_SAME_INPUTS,
  doomedPrefillCompactionSpent,
  declaredPatienceHonestFailTurn,
} from '../shared-state.js';
import { rootKeyOf } from '../../router/rate-limits.js';
import { setAgentStatus, writeAgentLastError } from '../agent-status.js';
import { tryHonestStopRecovery } from './honest-stop.js';
import { serveLater } from './serve-later.js';
import type { AgentTurnState } from './state.js';
import { currentAddress, userWords } from './turn-address.js';
import {
  formatErrorForHuman,
  formatTierBNoteForAgent,
  messageKeptWords,
} from './error-format.js';

const logger = createLogger('v2-recovery');

// A bare system row is hidden in default chat; OWNER_ALERT_DOJO_PREFIX makes it visible with no later
// turn to relay it. Callers post it only on turns a person is waiting on.
export function declaredPatienceStatusLine(trimmed: boolean): string {
  return `${OWNER_ALERT_DOJO_PREFIX} ${trimmed ? "the agent hit its model's size limit, so it is trimming its context and retrying now."
    : "the agent's model did not answer in time. The message is kept and is tried again in a minute."}`;
}

// The ask named briefly, no jargon or error codes. The size is the cause only of a refusal before the dial
// (`tooBig`), and didCompact keeps its trim clause honest; else the model was too slow. Strip the trigger's
// inbound marker first or the engine-only tag leaks.
export function declaredPatienceHonestFailNote(triggerContent: string | null, tooBig: boolean, didCompact: boolean): string {
  const stripped = stripInboundChannelMarker(triggerContent ?? '');
  const trimmed = stripped.replace(/\s+/g, ' ').trim();
  const preview = trimmed.length > 160 ? `${trimmed.slice(0, 160)}…` : trimmed;
  const askClause = preview ? ` "${preview}"` : '';
  const trimClause = didCompact
    ? 'even after it was trimmed once and tried again'
    : "and it couldn't be trimmed down enough to try again";
  return `${OWNER_ALERT_DOJO_PREFIX} the agent couldn't finish answering${askClause}: its model `
    + (tooBig ? `couldn't process this much context in time, ${trimClause}.` : 'did not answer in time.');
}

/** A turn with a person on the other end: the same predicate steps/teardown/finalize-record.ts uses,
 *  computed once at the caller and passed as a boolean to keep this file decoupled. */
export interface RecoveryTurnFacing {
  readonly isUserFacingTurn: boolean;
}

/** Cascade entry point: the first path that handles it wins, else an injury is recorded for the Healer. */
export async function recoverFromError(
  state: AgentTurnState,
  error: unknown,
  turnFacing: RecoveryTurnFacing,
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  const cause =
    error instanceof AgentError && error.cause instanceof Error
      ? error.cause.message
      : undefined;
  const code = error instanceof AgentError ? error.code : undefined;
  const fullErrText = cause ? `${message} ${cause}` : message;
  const agentId = state.agentId;
  // What the provider said, read ONCE for every step: the model layer attaches it at raise time.
  const facts = error instanceof AgentError && error.provider ? error.provider : classifyProviderError(error);

  // 0. A rate limit, an overload, or a call that never reached its provider waits on its request's row; nothing else handles it.
  const waitKind = facts.class === 'rate_limit' || facts.class === 'overloaded' ? facts.class : null;
  const offline = neverConnected(facts, fullErrText) && state.engineCutExit !== 'stream_idle';
  if (waitKind || offline) {
    const turnCtx = turnContext(agentId);
    if (turnCtx) turnCtx.retryAt = Date.now() + (offline ? 60 : Math.max(60, facts.retryAfterSeconds ?? 60)) * 1000;
    logger.info('v2: the request waits for its provider', { agentId, cause: offline ? 'never connected' : waitKind, retryAt: turnCtx?.retryAt }, agentId);
    return;
  }

  // 0.5. Declared-patience exhaustion, structural on `error.code` alone, BEFORE step 1; both
  //      shapes share one capped compact-and-retry; declared outside so the fall-through is defined.
  // This request's next attempt has failed, however it failed: its one compaction is used up and the mark goes.
  const retried = doomedPrefillCompactionSpent.delete(doomedPrefillKey(agentId));
  let declaredPatienceDidCompact = false;
  if (error instanceof AgentError && error.code === DECLARED_PATIENCE_EXCEEDED_CODE) {
    const compactAttempt = await tryDeclaredPatienceCompactOnceRecovery(state, retried, error.preDialRefusal);
    declaredPatienceDidCompact = compactAttempt.didCompact;
    if (compactAttempt.recovered) {
      // Fires once per doomed chain, so this status line is deduped for free; the answer follows.
      if (turnFacing.isUserFacingTurn) {
        const line = declaredPatienceStatusLine(compactAttempt.didCompact);
        persistAndBroadcastSystemNote(agentId, line);
        tellAgentWhatDojoSent({ agentId, recipient: 'the person who asked (on the dashboard)', text: line, why: compactAttempt.didCompact ? 'because your model hit its size limit' : 'because your model did not answer in time' });
      }
      return;
    }
    // The one attempt is spent: no step below knows this code, so it falls through to the honest fail.
  }

  // 0.9. The boundary's own over-budget refusal condenses and re-assembles once, or stops on a card.
  if (await (await import('./over-budget-assembly.js')).tryOverBudgetAssemblyRecovery(state, error)) return;
  if (await tryContextOverflowRecovery(state, fullErrText, message, code, cause)) {
    return;
  }

  if (await tryOutputTruncationRecovery(agentId, fullErrText)) {
    return;
  }

  // 3. Platform errors (Tier D): the user must act: human-language note, status='error', banner + iMessage.
  if (await tryHonestStopRecovery(state, error) || await tryPlatformErrorRecovery(state, fullErrText, message, facts, turnFacing)) {
    return;
  }

  // 4. Provider 4xx the agent can adapt to: note + wakeup, status STAYS idle (Tier B); cap: kind + inputs.
  if (!isEngineAssemblyFault(error) && await tryProviderRecovery(state, fullErrText, message, facts)) { // An engine fault is no provider 4xx
    return;
  }

  // 4.5. A provider that failed or hung up is no injury: the request is handed back, counted and due later, its one retry.
  const said = error instanceof AgentError ? error.provider : null;
  if ((said?.class === 'server' || said?.class === 'network') && state.engineCutExit !== 'stream_idle') {
    waitOutProviderFailure(agentId, turnFacing, message);
    return;
  }

  // 5. Unclassified: persist the plain note FIRST (context for the next turn), then record the wound.
  await recordInjury(state, message, cause, code, turnFacing, { tooBig: error instanceof AgentError && error.preDialRefusal, didCompact: declaredPatienceDidCompact });
}

function waitOutProviderFailure(agentId: string, turnFacing: RecoveryTurnFacing, message: string): void {
  logger.warn('v2: the provider failed; the request is owed again later', { agentId, message: message.slice(0, 200) }, agentId);
  // Another agent's request has no due of its own yet, unless a piece of work waits on it.
  const request = turnContext(agentId)?.servedRequest;
  if (request && !request.kept) serveLater({ kind: 'row', agentId, rowid: request.rowid }, Date.now() + 60_000, 'its provider failed');
  if (!turnFacing.isUserFacingTurn) return;
  broadcast({
    type: 'chat:error', agentId, error: 'The AI provider did not answer. Your message is kept.',
    code: 'MODEL_FAILED', severity: 'warning', cardClass: 'informational', retryable: false,
  });
}

/** Fingerprint of the agent's "inputs": stable across identical retries, changes when the
 *  trigger or last response differs. Cheap, no DB query. */
export function computeInputsFingerprint(state: AgentTurnState): string {
  const trigger = state.lastUserMessageContent?.slice(0, 200) ?? '';
  const r = state.lastResponse;
  const lastResp = r ? `${r.content ?? ''}|${r.toolCalls.map((tc) => `${tc.name}:${JSON.stringify(tc.arguments)}`).sort().join(',')}` : '';
  let h = 0;
  const seed = `${trigger}|${lastResp}`;
  for (let i = 0; i < seed.length; i++) {
    h = ((h << 5) - h) + seed.charCodeAt(i);
    h |= 0;
  }
  // The turn number is NOT an input: with it the streak could only match within one turn.
  return `h${h.toString(36)}`;
}

// Both run it through the one door the context gate's surrenders use (`parkAfterForcedPass`): the wake is
// queued when the pass reclaimed, or set for the compaction brake's expiry when the brake binds.
// `brakedBefore` is read before the pass is asked, as the gate reads it; `afterPass` runs before the park,
// never after a throw that goes on. With `slowDial` a pass that freed nothing, or threw, means a slow model
// and no full context: the job is tried again in a minute, and the answer is false.
async function forcedPassThenPark(state: AgentTurnState, reason: string, slowDial = false, afterPass?: () => void): Promise<boolean> {
  const { agentId } = state;
  const { checkAndCompact } = await import('../../memory/compaction.js');
  const { agentTurnWindow } = await import('../../router/router-window.js');
  const contextWindow = state.lockedModelId ? agentTurnWindow(agentId, state.lockedModelId) : state.contextWindow;
  const brakedBefore = compactionBrakeMsLeft(agentId) !== null;
  const ran = await checkAndCompact(agentId, state.configuredModelId, contextWindow, { force: true, inTurn: true, dialedModelId: state.lockedModelId ?? state.configuredModelId })
    .catch((err: unknown): CompactionResult => { if (slowDial) return { leafCreated: 0, tokensReclaimed: 0 }; throw err; });   // its door logged the throw
  if (ran.lockBusy) { parkUntilCompactionLands(agentId, reason); return true; }   // Never wait on its lock
  afterPass?.();
  if (slowDial && !progressed(ran)) { parkJob(agentId, reason, Date.now() + 60_000); return false; }
  parkAfterForcedPass(agentId, reason, brakedBefore);
  return true;
}

async function tryContextOverflowRecovery(
  state: AgentTurnState,
  fullErrText: string,
  message: string,
  code: string | undefined,
  cause: string | undefined,
): Promise<boolean> {
  const agentId = state.agentId;
  try {
    const { isContextOverflowError, recoverDreamerFromContextOverflow } = await import(
      '../../vault/maintenance.js'
    );
    if (!isContextOverflowError(fullErrText)) return false;

    // BOUNDED (200) like every log message here: a provider's overflow text can echo the whole
    // prompt and push the `code`/`cause` that classify the death past the reader's truncation.
    logger.warn(`v2: context overflow detected: ${message.slice(0, 200)}`, { agentId, code, cause }, agentId);

    const { getDreamerAgentId } = await import('../../config/platform.js');
    if (agentId === getDreamerAgentId()) {
      // Dreamer has a structured pending-batch queue we can re-shape.
      const recovered = await recoverDreamerFromContextOverflow(agentId, fullErrText);
      if (recovered) {
        logger.warn('v2: recovered from Dreamer context overflow by splitting batch', { agentId }, agentId);
        return true;
      }
      return false;
    }

    // Non-Dreamer agents: force a compaction, then park with the wake the pass left behind.
    await forcedPassThenPark(state, 'recovery-forced-compaction');
    logger.warn('v2: forced compaction after context overflow on non-Dreamer agent', { agentId }, agentId);
    return true;
  } catch (recovErr) {
    logger.warn('v2: context overflow recovery attempt failed', {
      agentId,
      error: recovErr instanceof Error ? recovErr.message : String(recovErr),
    }, agentId);
    return false;
  }
}

// Its own step, not folded into the overflow recovery above: that fires on provider PROSE, this on the
// STRUCTURAL `error.code`; sharing a function would let either edit widen what the other one fires on.
// Capped at ONE attempt per doomed request, unlike overflow: a repeat after one forced compaction asks the
// same question twice, while another request earns its own try.
/** Two facts: `recovered` = the retry is set (caller returns early); `didCompact` = a forced pass ran for this
 *  request, now or on its earlier try, and it was not a slow model's pass that freed nothing. */
interface DeclaredPatienceCompactAttempt {
  recovered: boolean;
  didCompact: boolean;
}

/** The request this agent is serving, beside the agent: the attempt is that request's, not the next person's. */
export const doomedPrefillKey = (agentId: string): string => `${agentId}:${rootKeyOf(agentId) ?? ''}`;

async function tryDeclaredPatienceCompactOnceRecovery(
  state: AgentTurnState,
  retried: boolean,
  preDialRefusal: boolean,
): Promise<DeclaredPatienceCompactAttempt> {
  const agentId = state.agentId;
  const turnNumber = state.turnNumber;
  if (retried) return { recovered: false, didCompact: true };

  try {
    const didCompact = await forcedPassThenPark(state, 'recovery-doomed-prefill-compaction', !preDialRefusal, () => doomedPrefillCompactionSpent.add(doomedPrefillKey(agentId)));
    logger.warn('v2: forced compaction after a declared-patience exhaustion', { agentId, turnNumber }, agentId);
    return { recovered: true, didCompact };
  } catch (recovErr) {
    logger.warn('v2: declared-patience compact-once recovery attempt failed', {
      agentId,
      error: recovErr instanceof Error ? recovErr.message : String(recovErr),
    }, agentId);
    return { recovered: false, didCompact: false };
  }
}

async function tryOutputTruncationRecovery(
  agentId: string,
  fullErrText: string,
): Promise<boolean> {
  const lower = fullErrText.toLowerCase();
  // Match the providers' raise-time phrasings; conservative: only obvious output-budget-exceeded ones.
  const matches =
    /(max[_\s-]?output[_\s-]?tokens|output[_\s-]?token[_\s-]?limit|output[_\s-]?(token|length).*(exceed|limit)|exceed.*output[_\s-]?token)/i.test(
      fullErrText,
    ) ||
    (lower.includes('max_tokens') && lower.includes('exceed'));
  if (!matches) return false;

  logger.warn('v2: output truncation thrown as error: system note + wakeup', {
    agentId,
    errorPreview: fullErrText.slice(0, 200),
  }, agentId);

  noteForRetry(agentId, `[System: ${formatTierBNoteForAgent('output_truncated')}]`);
  tryAgainAtOnce(agentId);
  return true;
}

// Which ability each refusal proves the dialled model lacks.
const LEARNED_REFUSAL: Partial<Record<RecoverableProviderErrorKind, Capability>> = { vision_mismatch: 'vision', tools_unsupported: 'tools' };

async function tryProviderRecovery(
  state: AgentTurnState,
  fullErrText: string,
  message: string,
  facts: ProviderErrorFacts,
): Promise<boolean> {
  const agentId = state.agentId;
  let recovery;
  try {
    recovery = classifyRecoverableProviderError(fullErrText, facts);
  } catch (err) {
    logger.warn('v2: provider classifier threw', {
      agentId,
      error: err instanceof Error ? err.message : String(err),
    }, agentId);
    return false;
  }
  if (!recovery) return false;

  // A retry is wasteful only when the same kind fires with the same inputs fingerprint.
  const fingerprint = computeInputsFingerprint(state);
  const prev = recoveryRunStreak.get(agentId);
  const sameKindSameInputs =
    prev?.kind === recovery.kind && prev?.inputsFingerprint === fingerprint;
  const newCount = sameKindSameInputs ? prev!.count + 1 : 1;
  recoveryRunStreak.set(agentId, {
    kind: recovery.kind,
    inputsFingerprint: fingerprint,
    count: newCount,
  });

  if (newCount > MAX_INLOOP_RECOVERIES_SAME_INPUTS) {
    // Same error, same inputs, repeatedly: stop looping and hand the agent to the Healer, still IDLE.
    recoveryRunStreak.delete(agentId);
    logger.warn('v2: in-loop recovery exhausted on same inputs: handing off to Healer (Tier C)', {
      agentId,
      kind: recovery.kind,
      count: newCount,
      fingerprint,
    }, agentId);
    const giveUpNote =
      `[System: We have tried this recovery ${newCount} times with the same approach and it keeps failing. ` +
      `The Healer is being notified to investigate. ` +
      `If ${userWords(currentAddress(agentId))} is waiting, apologize and tell them you ran into a problem you cannot work around right now.]`;
    noteForRetry(agentId, giveUpNote);
    // Fall through: recordInjury persists the Tier B note and keeps the agent recoverable, not 'error'.
    return false;
  }

  logger.warn('v2: recoverable provider error: injecting Tier B system note', {
    agentId,
    kind: recovery.kind,
    count: newCount,
    fingerprint,
    message: message.slice(0, 200),
  }, agentId);

  // The refused ability comes off the model the turn really dialled, so later turns do not send it again.
  const learned = LEARNED_REFUSAL[recovery.kind];
  const dialled = turnContext(agentId)?.dialledModelId;
  if (learned && dialled) {
    try {
      const { removeCapability } = await import('../../services/capabilities.js');
      removeCapability(dialled, learned);
    } catch { /* best effort; recovery still proceeds */ }
  }

  // The agent note comes from the spec table via formatTierBNoteForAgent, one source of wording.
  const tierBBody = formatTierBNoteForAgent(recovery.kind, { address: currentAddress(agentId) });
  const systemNote = `[System: ${tierBBody}]`;
  noteForRetry(agentId, systemNote);

  // Tier B: NO status change; the agent retries with the note in context.
  tryAgainAtOnce(agentId);
  return true;
}

/** Tier D: true platform conditions (auth, access, quota): the agent CAN'T proceed, the user
 *  must act. Returns true when handled, so the caller must NOT fall through to recordInjury. */
async function tryPlatformErrorRecovery(
  state: AgentTurnState,
  fullErrText: string,
  message: string,
  facts: ProviderErrorFacts,
  turnFacing: RecoveryTurnFacing,
): Promise<boolean> {
  const agentId = state.agentId;
  let platform;
  try {
    platform = classifyPlatformError(fullErrText, facts);
  } catch (err) {
    logger.warn('v2: platform classifier threw', {
      agentId,
      error: err instanceof Error ? err.message : String(err),
    }, agentId);
    return false;
  }
  if (!platform) return false;

  // The provider is the one of the model this turn dialled, not of the agent's own setting.
  let agentName = agentId;
  let providerName: string | undefined;
  try {
    const row = getDb()
      .prepare(`
        SELECT a.name AS agent_name, p.name AS provider_name
        FROM agents a
        LEFT JOIN models m ON m.id = COALESCE(?, a.model_id)
        LEFT JOIN providers p ON p.id = m.provider_id
        WHERE a.id = ?
      `)
      .get(turnContext(agentId)?.dialledModelId ?? null, agentId) as { agent_name: string; provider_name: string | null } | undefined;
    if (row?.agent_name) agentName = row.agent_name;
    if (row?.provider_name) providerName = row.provider_name;
  } catch { /* */ }

  logger.error('v2: platform error: Tier D (locking agent, alerting user)', {
    agentId, kind: platform.kind, message: message.slice(0, 200),
  }, agentId);

  // Save an owner-facing chat-history note as a system row (which the model never sees), naming
  // the platform fault; on a turn that served a person, it says his message waits for the fix.
  const humanText = formatErrorForHuman(platform.kind, { agentName, providerName });
  // Only a turn that served a person names his message; it waits for his fix.
  const shownText = !turnFacing.isUserFacingTurn ? humanText : `${humanText} ${messageKeptWords('after-fix')}`;
  const systemNote = `[System (platform error): ${shownText}]`;
  persistAndBroadcastSystemNote(agentId, systemNote);

  // status='error' AND the sanitized last_error in ONE statement: two could leave an `error`
  // row with a NULL last_error, invisible to the rehydrate sweep that rescues it on restart.
  setAgentStatus(agentId, 'error', { lastError: `[${platform.kind}] ${message.slice(0, 400)}` });

  const code =
    platform.kind === 'auth_invalid' ? 'AUTH_INVALID' as const :
    platform.kind === 'access_denied' ? 'ACCESS_DENIED' as const :
    'QUOTA_EXHAUSTED' as const;
  broadcast({
    type: 'chat:error',
    agentId,
    error: shownText,
    code,
    severity: 'error',
    cardClass: 'action',   // a platform lock: the engine cannot proceed until he fixes the account or the quota
    retryable: false,
  });

  try {
    const { onAgentInjured } = await import('../../healer/injury-recovery.js');
    onAgentInjured(agentId, `[${platform.kind}] ${humanText}`);
  } catch { /* */ }

  return true;
}

async function recordInjury(
  state: AgentTurnState,
  message: string,
  cause: string | undefined,
  code: string | undefined,
  turnFacing: RecoveryTurnFacing,
  /** What the last line may say of the size; only read under `DECLARED_PATIENCE_EXCEEDED_CODE`. */
  size: { tooBig: boolean; didCompact: boolean },
): Promise<void> {
  const agentId = state.agentId;
  // BOUNDED, same reason and 200 as the sibling above: the first line a reader sees when a turn died.
  logger.error(`v2 agent loop failed: ${message.slice(0, 200)}`, { agentId, code, cause }, agentId);
  // A dead turn gets an honest terminal state; this closes the row before `finalizeTurn` can, so
  // the cause the engine OBSERVED lands; `classifyThrownCut` answers null, recording `unknown`.
  try { markTurnDied(agentId, state.turnNumber, state.engineCutExit ?? 'unknown'); } catch { /* best effort */ }

  // THE ONLY PLACE THIS MARKER IS SET: reaching recordInjury with the patience code means every
  // earlier step declined, so THIS is the honest-fail turn; keyed by turn for the wake gate.
  if (code === DECLARED_PATIENCE_EXCEEDED_CODE) {
    declaredPatienceHonestFailTurn.set(agentId, state.turnNumber);
  }

  // ALWAYS persist a chat-history system note FIRST so the agent has context on its next turn;
  // plain language, never raw provider JSON. A rate limit, a provider's failure or out of credit never reaches here.
  // The patience honest fail has no later turn coming on its own, so on a human-facing turn
  // the generic apology note is REPLACED by one honest in-channel line naming the ask and cause.
  const isDeclaredPatienceHonestFail = code === DECLARED_PATIENCE_EXCEEDED_CODE;
  if (isDeclaredPatienceHonestFail && turnFacing.isUserFacingTurn) {
    // A job turn has no fresh trigger: the line names the request its job started from.
    const root = turnContext(agentId)?.root?.sourceMessageId;
    const asked = state.lastUserMessageContent ?? (root ? getMessagesByIds([root])[0]?.content : null) ?? null;
    const honestFail = declaredPatienceHonestFailNote(asked, size.tooBig, size.didCompact);
    persistAndBroadcastSystemNote(agentId, honestFail);
    tellAgentWhatDojoSent({ agentId, recipient: 'the person who asked (on the dashboard)', text: honestFail, why: 'because your model could not finish this answer' });
  } else {
    noteForRetry(
      agentId,
      `[System: Your last turn stopped on an error the Dojo could not sort out. What ` +
      `${userWords(currentAddress(agentId))} asked is still waiting: answer it now, or say plainly what you could not do.]`,
    );
  }

  // Loop detection (5 errors in 2min -> pause) stays as the SAFETY NET for genuine error
  // loops; Tier B errors no longer reach here, so it should rarely trip now.
  // Persisted for the healer, and computed BEFORE the pause decision so the status write carries it.
  const errDetail = (cause ? `${message} (${cause})` : message).slice(0, 500);

  const paused = recordError(agentId);
  if (!paused) {
    // status='error' stays here for unclassified/rate-limit paths; one statement for status
    // AND the diagnostic, so this arm cannot leave an `error` row with a NULL `last_error`.
    setAgentStatus(agentId, 'error', { lastError: errDetail });
  } else {
    // The PAUSED arm keeps two writes deliberately: `recordError` already moved the status
    // inside `agent/errors.ts`; the window they leave is what the rehydrate sweep catches.
    try { writeAgentLastError(agentId, errDetail); } catch { /* best effort */ }
  }

  // `code` rides along with `message` to the healer: the live path gets the code; only the
  // restart path holding `agents.last_error` carries the identical phrase instead.
  let willRetry = false;
  try {
    const { onAgentInjured } = await import('../../healer/injury-recovery.js');
    const root = turnContext(agentId)?.root;
    willRetry = onAgentInjured(agentId, message, code) && !(root?.kind === 'ask' && onLastTry(root.id));
  } catch {
    /* module may not be available */
  }

  // Broadcast the plain-English chat:error toast; the system note above is the durable
  // record and this toast the ephemeral signal.
  const userMsg = paused
    ? pausedWords(agentId) // the owner card's words: on this chat the two fold into one
    : `Agent hit an error.${turnFacing.isUserFacingTurn ? ` ${messageKeptWords(willRetry ? 'retried' : 'next-message')}` : ''}`;
  broadcast({
    type: 'chat:error',
    agentId,
    error: userMsg,
    code: paused ? 'ERROR_LOOP' : 'MODEL_FAILED',
    // An error alone asks nothing of the user: only a paused agent is his.
    severity: paused ? 'error' : 'warning',
    cardClass: paused ? 'action' : 'informational',
    retryable: false,
  });
}

/** What this turn served is served again now, with the note in view (`finalize-record.ts` reads it). */
const tryAgainAtOnce = (agentId: string): void => { const bag = turnContext(agentId); if (bag) bag.againAtOnce = true; };

/** A note to the agent itself rides its next turn's view (a system row is never shown to the model). */
const noteForRetry = (agentId: string, brief: string): void => { postAgentNotice({ toAgentId: agentId, fromName: 'Recovery', brief, selfIntro: false }); };

function persistAndBroadcastSystemNote(agentId: string, content: string): void {
  try {
    const noteId = uuidv4();
    insertMessageIfAbsent({ id: noteId, agentId, role: 'system', content });
    broadcast({
      type: 'chat:message',
      agentId,
      message: {
        id: noteId,
        agentId,
        role: 'system',
        content,
        tokenCount: null,
        modelId: null,
        cost: null,
        latencyMs: null,
        createdAt: new Date().toISOString(),
      },
    });
  } catch {
    /* best effort */
  }
}
