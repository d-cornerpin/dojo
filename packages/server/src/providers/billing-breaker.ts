// Circuit breaker for PERMANENT provider failures (402 no balance, 401 rejected key, 403 refused), which
// retrying cannot fix. After PERMANENT_FAILURES_TO_BREAK of them the breaker is OPEN: the summary writer skips the
// provider, the router takes it only when nothing else is left, and the owner gets one card. A refused access counts
// for its model alone. It never decays; it closes on a successful call, a saved key or a successful check of the provider.

import { createLogger } from '../logger.js';
import { getDb } from '../db/connection.js';
import { broadcast } from '../gateway/ws.js';
import {
  classifyProviderErrorText, statusIsAnchored, type ProviderErrorFacts,
} from '../agent/provider-error.js';

const logger = createLogger('billing-breaker');

/** One failure can be a 402 racing a fresh top-up; a third buys nothing. */
export const PERMANENT_FAILURES_TO_BREAK = 2;

export type PermanentReason = 'no_balance' | 'credential_rejected' | 'access_refused';

export interface OpenBreaker {
  providerId: string;
  reason: PermanentReason;
  failures: number;
  since: string;
  /** The provider's own error text, shown on the card; never a secret. */
  detail: string;
}

/** What the two maps are keyed by: the provider, or one model of it. */
const keyOf = (providerId: string, modelId?: string): string => (modelId ? `${providerId}\n${modelId}` : providerId);
const permanentFailureCounts = new Map<string, number>();
const openBreakers = new Map<string, OpenBreaker>();

/** Maps a classified error to a permanent reason; null (including unclassifiable) is not permanent. */
function reasonForClass(c: ProviderErrorFacts['class']): PermanentReason | null {
  switch (c) {
    case 'quota': return 'no_balance';
    case 'auth': return 'credential_rejected';
    case 'access_denied': return 'access_refused';
    default: return null;
  }
}

export function permanentFailureReason(
  errText: string, facts?: ProviderErrorFacts,
): PermanentReason | null {
  const text = errText ?? '';
  const f = facts ?? classifyProviderErrorText(text);
  const reason = reasonForClass(f.class);
  if (!reason) return null;

  // The class alone is not enough: it comes from a substring match on the status number, so digits in a
  // model name, progress ratio, URL or retry counter would read as permanent. Require one of three proofs:
  const permanent = (
    // 1. The SDK's own status or body field (a real error object, not prose).
    ((f.basis === 'status' || f.basis === 'body') && f.status !== null)
    // 2. The number sits where a status goes (leading, or after error/status/code).
    || (f.status !== null && statusIsAnchored(text, f.status))
    // 3. The words alone carry it: with digits stripped, the one classifier gives the same class.
    || reasonForClass(classifyProviderErrorText(text.replace(/\d/g, '#')).class) === reason
  );

  // Uncertain means TRANSIENT: a missed latch costs retries on one call, a false latch takes a working
  // provider off the board.
  return permanent ? reason : null;
}

function modelNamed(modelId: string | undefined): string {
  let name: string | undefined;
  try { name = (getDb().prepare('SELECT name FROM models WHERE id = ?').get(modelId) as { name: string } | undefined)?.name; } catch { /* the id is told */ }
  return modelId ? `the model "${name ?? modelId}"` : 'a model';
}

function cardText(providerId: string, reason: PermanentReason, modelId?: string): string {
  switch (reason) {
    case 'no_balance':
      return `Provider "${providerId}" is out of balance: it refused every call (HTTP 402). `
        + 'Top up that account and press Sync Models and Pricing on it in Settings → Providers, or switch this agent to another provider. '
        + 'Until you do, the router uses it only when an agent has no other provider.';
    case 'credential_rejected':
      return `Provider "${providerId}" rejected its credential (HTTP 401). `
        + 'The key is missing, expired or revoked: paste a fresh one in Settings → Providers. '
        + 'Until you do, the router uses it only when an agent has no other provider.';
    case 'access_refused':
      return `Provider "${providerId}" refused access to ${modelNamed(modelId)} (HTTP 403). `
        + 'Enable that model on the account and press Sync Models and Pricing in Settings → Providers, or pick another model. '
        + 'Until you do, the router uses that model only when nothing else is left.';
  }
}

/** Records one PERMANENT failure; returns the breaker when this call opened it. Once open, never re-carded. */
export function recordPermanentFailure(
  providerId: string, reason: PermanentReason, detail: string, agentId?: string, failedModelId?: string,
): OpenBreaker | null {
  const modelId = reason === 'access_refused' ? failedModelId : undefined;
  const key = keyOf(providerId, modelId);
  const already = openBreakers.get(key);
  if (already) {
    already.failures += 1;
    return null;
  }
  const n = (permanentFailureCounts.get(key) ?? 0) + 1;
  permanentFailureCounts.set(key, n);
  logger.warn('Permanent provider failure recorded', {
    providerId, modelId, reason, failures: n, threshold: PERMANENT_FAILURES_TO_BREAK,
  }, agentId);
  if (n < PERMANENT_FAILURES_TO_BREAK) return null;

  const open: OpenBreaker = {
    providerId, reason, failures: n, since: new Date().toISOString(),
    detail: (detail ?? '').slice(0, 300),
  };
  openBreakers.set(key, open);
  logger.error('Provider breaker OPEN: permanent failures, passed over until a call works or the owner acts', {
    providerId, modelId, reason, failures: n,
  }, agentId);
  try {
    // The same chat:error frame the context gate uses; QUOTA_EXHAUSTED means the user must act.
    broadcast({
      type: 'chat:error',
      agentId: agentId ?? '',
      error: cardText(providerId, reason, modelId),
      code: 'QUOTA_EXHAUSTED',
      severity: 'error',
      cardClass: 'action',   // the owner tops up or changes the key
      retryable: false,
    });
  } catch { /* a card nobody could be shown is not a reason to keep dialling */ }
  return open;
}

export function noteProviderFailure(
  providerId: string, errText: string, agentId?: string, facts?: ProviderErrorFacts, modelId?: string,
): OpenBreaker | null {
  const reason = permanentFailureReason(errText, facts);
  if (!reason) return null;   // transient: the recovery cascade owns it, unchanged
  return recordPermanentFailure(providerId, reason, errText, agentId, modelId);
}

/** A call that worked clears the provider and the model that answered; a saved key or a good check (no model named)
 *  clears every model of the provider too. */
export function noteProviderSuccess(providerId: string, modelId?: string): void {
  const cleared = (key: string): boolean =>
    key === providerId || (modelId ? key === keyOf(providerId, modelId) : key.startsWith(`${providerId}\n`));
  for (const key of [...permanentFailureCounts.keys()].filter(cleared)) {
    permanentFailureCounts.delete(key);
    if (openBreakers.delete(key)) logger.info('Provider breaker closed', { providerId, modelId });
  }
}

/** The open breaker of the provider, or of this one model of it. */
export function providerBreaker(providerId: string, modelId?: string): OpenBreaker | null {
  return openBreakers.get(providerId) ?? openBreakers.get(keyOf(providerId, modelId)) ?? null;
}

export function mayDialProvider(providerId: string, modelId?: string): boolean {
  return providerBreaker(providerId, modelId) === null;
}

export function __resetBreakersForTests(): void {
  permanentFailureCounts.clear();
  openBreakers.clear();
}
