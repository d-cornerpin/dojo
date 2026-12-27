// WHAT THE PROVIDER ACTUALLY SAID. When it ANSWERED, the HTTP status decides and
// the structured body (error.type / code) refines; no answer means the transport
// code decides; prose is LAST and matches a status only as a boundary-edged TOKEN.
// basis records which answered, so "we guessed from words" never reads as fact.

import { DECLARED_PATIENCE_EXCEEDED_CODE } from './stream-patience.js';

export type ProviderErrorClass =
  | 'auth'
  | 'access_denied'
  /** Billing/quota exhausted: distinct from a per-minute rate limit. */
  | 'quota'
  | 'rate_limit'
  | 'overloaded'
  | 'server'
  /** Our request's fault (4xx): too long, malformed, unsupported. Retrying unchanged fails forever. */
  | 'bad_request'
  /** The request never got an HTTP answer at all. */
  | 'network'
  /** A watchdog cut the call before the FIRST token on a provider that DECLARED its bound.
   *  Never retryable: re-dialing restarts the whole prefill only to fail at the same bound. */
  | 'declared_patience_exceeded'
  /** We genuinely do not know. Never guessed at. */
  | 'unknown';

/** Where the verdict came from: never inferred, always recorded. */
export type ProviderErrorBasis = 'status' | 'body' | 'transport' | 'text' | 'none';

export interface ProviderErrorFacts {
  class: ProviderErrorClass;
  /** The HTTP status the provider answered with; null when it never answered. */
  status: number | null;
  /** The provider's own machine-readable type, e.g. `rate_limit_error`, `insufficient_quota`. */
  providerType: string | null;
  /** The socket or connection code of a call that got no HTTP answer, e.g. `ECONNREFUSED` or `ECONNRESET`. */
  transportCode: string | null;
  /** Seconds from a `retry-after` header, when the provider sent one. */
  retryAfterSeconds: number | null;
  basis: ProviderErrorBasis;
}

/** bad_request is NOT retryable: the same bytes are refused the same way forever. */
export const RETRYABLE_PROVIDER_CLASSES: ReadonlySet<ProviderErrorClass> =
  new Set<ProviderErrorClass>(['rate_limit', 'overloaded', 'server', 'network']);

export function isRetryableProviderClass(c: ProviderErrorClass): boolean {
  return RETRYABLE_PROVIDER_CLASSES.has(c);
}

/** Did the call never reach its provider? Read by recovery's wait; `text` covers a string read back after a restart. */
export function neverConnected(facts: ProviderErrorFacts, text = ''): boolean {
  return (facts.transportCode !== null && NEVER_CONNECTED_CODES.has(facts.transportCode))
    || /enotfound|eai_again|getaddrinfo|econnrefused|ehostunreach|enetunreach/i.test(text);
}

/** A gateway's word that no answer came from behind it: a write may have been done all the same. */
export const noAnswerBehind = (status: number): boolean => status === 502 || status === 504;

/** How a failed call to a service is told: `unanswered` (nobody said what became of it) leaves a write unknown. */
export function failedCall(write: boolean, msg: string, unanswered: boolean): { error: string; unknown: boolean } {
  const unknown = unanswered && write;
  return { error: unknown ? `${msg} (no answer came back, so it may have gone through: check before you do it again.)` : msg, unknown };
}

/** Socket and connection codes that make a failure class `network` (no HTTP answer), before or after the stream started; only NEVER_CONNECTED_CODES means the call never reached the provider. */
const TRANSPORT_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE',
  'EHOSTUNREACH', 'ENETUNREACH', 'ECONNABORTED', 'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET', 'ERR_SOCKET_CONNECTION_TIMEOUT',
]);

/** Codes that mean the call never reached a provider: nothing was sent and nothing was billed. */
const NEVER_CONNECTED_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'ERR_SOCKET_CONNECTION_TIMEOUT']);

/** Statuses match as boundary-edged tokens, never digit runs: the reason prose is safe at all. */
function hasStatusToken(text: string, status: number): boolean {
  return new RegExp(`(?<![\\w.])${status}(?![\\w.])`).test(text);
}

/** Permanence asks the stricter question: does the number appear WHERE A STATUS IS
 *  ANNOUNCED? Only LEADING (the message opens with it, optional HTTP version prefix) or
 *  INTRODUCED (a status-word sits just before: `status code 402`, `API error 402:`).
 *  LEADING takes whitespace only; bare `code` is no introducer. Else: no evidence. A token alone matches
 *  `gpt-402-turbo` and `completed 402 of 500 tokens`; a permanent verdict must not. `err`/`error` stay bare
 *  on purpose (`API error 402:`); the test tables STILL_ANCHORED / INNOCENT_SHAPES hold the shapes. */
export function statusIsAnchored(text: string, status: number): boolean {
  const s = String(status);
  const sep = '[\\s:=>"\'\\-]{0,4}';
  // `(?:error|status)[\s_-]{1,2}code` is the compound form; bare `code` is deliberately absent.
  const introducer = '(?:https?|status|statuscode|status_code|httpstatus|http_status'
    + '|(?:error|status)[\\s_-]{1,2}code|err|error|errored)';
  return new RegExp(
    `^\\s*(?:http/\\d(?:\\.\\d)?\\s+)?${s}(?![\\w.])`
    + `|(?:^|[^\\w.])${introducer}${sep}${s}(?![\\w.])`,
    'i',
  ).test(text ?? '');
}

/** "quota" names two facts: OUT OF CREDIT (owner's to fix) and a per-minute limit (a wait).
 *  Only money words return `quota`: `billing` counts unless the text names a window. */
export function namesMoney(lower: string): boolean {
  if (lower.includes('insufficient_quota') || lower.includes('insufficient balance') || lower.includes('insufficient_balance')
    || lower.includes('insufficient funds') || lower.includes('insufficient credit')
    || lower.includes('credit balance is too low')) return true;
  return (lower.includes('billing') || lower.includes('exceeded your current quota'))
    && !/per (second|minute|hour|day)|resource_exhausted/.test(lower);
}

/** A 404 that names the model: it is gone from this provider, or was never there. */
function namesMissingModel(lower: string): boolean {
  return lower.includes('model') && /not[ _]found|does not exist/.test(lower);
}

function statusToClass(status: number, providerType: string | null): ProviderErrorClass {
  const t = (providerType ?? '').toLowerCase();
  if (status === 401) return 'auth';
  if (status === 403) return 'access_denied';
  if (status === 402) return 'quota';
  if (status === 429) {
    // A 429 is a rate limit unless the provider names the money: waiting fixes one, never the other.
    return t.includes('billing') || t.includes('insufficient') ? 'quota' : 'rate_limit';
  }
  if (status === 408) return 'overloaded';
  if (status === 529 || status === 503) return 'overloaded';
  if (status >= 500) return 'server';
  if (status >= 400) return 'bad_request';
  return 'unknown';
}

/** Pull a number out of whatever shape the SDK put it in. */
function readStatus(err: Record<string, unknown>): number | null {
  for (const key of ['status', 'statusCode']) {
    const v = err[key];
    if (typeof v === 'number' && v >= 100 && v <= 599) return v;
  }
  const response = err.response;
  if (response && typeof response === 'object') {
    const v = (response as Record<string, unknown>).status;
    if (typeof v === 'number' && v >= 100 && v <= 599) return v;
  }
  return null;
}

/** The provider's own machine-readable type, from any of the three shapes in use. */
function readProviderType(err: Record<string, unknown>): string | null {
  // Anthropic: `err.error` is the parsed body `{ type: 'error', error: { type, message } }`.
  const body = err.error;
  if (body && typeof body === 'object') {
    const inner = (body as Record<string, unknown>).error;
    if (inner && typeof inner === 'object') {
      const t = (inner as Record<string, unknown>).type;
      if (typeof t === 'string' && t) return t;
      const c = (inner as Record<string, unknown>).code;
      if (typeof c === 'string' && c) return c;
    }
    const t = (body as Record<string, unknown>).type;
    if (typeof t === 'string' && t && t !== 'error') return t;
  }
  // OpenAI: `err.type` / `err.code` sit on the APIError itself.
  for (const key of ['type', 'code']) {
    const v = err[key];
    if (typeof v === 'string' && v && !TRANSPORT_CODES.has(v)) return v;
  }
  return null;
}

function readTransportCode(err: Record<string, unknown>): string | null {
  // The SDKs wrap the socket error twice: APIConnectionError -> TypeError('fetch failed') -> { code }.
  for (let e: unknown = err, depth = 0; e && typeof e === 'object' && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const c = (e as Record<string, unknown>).code;
    if (typeof c === 'string' && TRANSPORT_CODES.has(c)) return c;
  }
  return null;
}

function readRetryAfter(err: Record<string, unknown>): number | null {
  const headers = err.headers;
  if (!headers || typeof headers !== 'object') return null;
  // Both SDKs put a fetch `Headers` object on their errors, readable only through `.get`.
  const raw = typeof (headers as Headers).get === 'function'
    ? (headers as Headers).get('retry-after')
    : (headers as Record<string, unknown>)['retry-after'] ?? (headers as Record<string, unknown>)['Retry-After'];
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw !== 'string') return null;
  const secs = parseInt(raw, 10);
  return Number.isNaN(secs) ? null : secs;
}

/** The prose fallback: ONE table in one place for callers holding only a string (a persisted
 *  `last_error`, text crossing a process boundary). Statuses match as tokens, words as substrings. */
export function classifyProviderErrorText(text: string): ProviderErrorFacts {
  const none: ProviderErrorFacts = {
    class: 'unknown', status: null, providerType: null,
    transportCode: null, retryAfterSeconds: null, basis: 'none',
  };
  if (!text) return none;
  const lower = text.toLowerCase();
  const decided = (c: ProviderErrorClass, status: number | null = null): ProviderErrorFacts => ({
    class: c, status, providerType: null, transportCode: null,
    retryAfterSeconds: null, basis: 'text',
  });

  // Order IS the precedence: quota before rate_limit (only one is fixed by waiting);
  // 402 ANCHORED, so an innocent count cannot latch the QUOTA_EXHAUSTED lock.
  const anchored402 = statusIsAnchored(lower, 402);
  if (anchored402 || namesMoney(lower)) {
    return decided('quota', anchored402 ? 402 : null);
  }
  if (hasStatusToken(lower, 429) || lower.includes('rate_limit') || lower.includes('rate limit')
    || lower.includes('too many requests') || lower.includes('usage limit')) {
    return decided('rate_limit', hasStatusToken(lower, 429) ? 429 : null);
  }
  if (hasStatusToken(lower, 401) || lower.includes('unauthorized')
    || lower.includes('invalid_api_key') || lower.includes('invalid api key')
    || lower.includes('authentication_error')
    || (lower.includes('api key')
      && (lower.includes('expired') || lower.includes('revoked')
        || lower.includes('not valid') || lower.includes('invalid')))) {
    return decided('auth', hasStatusToken(lower, 401) ? 401 : null);
  }
  if (hasStatusToken(lower, 403) || lower.includes('forbidden') || lower.includes('permission_error')) {
    return decided('access_denied', hasStatusToken(lower, 403) ? 403 : null);
  }
  if (lower.includes('overloaded') || hasStatusToken(lower, 529) || hasStatusToken(lower, 503)
    || lower.includes('service unavailable')) {
    return decided('overloaded', hasStatusToken(lower, 529) ? 529 : hasStatusToken(lower, 503) ? 503 : null);
  }
  if (hasStatusToken(lower, 500) || hasStatusToken(lower, 502) || hasStatusToken(lower, 504)
    || lower.includes('internal server error') || lower.includes('bad gateway')) {
    return decided('server');
  }
  for (const code of TRANSPORT_CODES) {
    if (lower.includes(code.toLowerCase())) return decided('network');
  }
  if (lower.includes('fetch failed') || lower.includes('socket hang up') || lower.includes('socket')
    || /(?:^|:\s*)terminated\.?$/.test(lower.trim())
    || lower.includes('other side closed') || lower.includes('getaddrinfo') || lower.includes('network')
    || lower.includes('timed out') || lower.includes('timeout')
    // A stream hung up mid-answer, as our two transports and the Anthropic SDK word it.
    || /stream ended (without|before)|request ended without sending any chunks/.test(lower)) {
    return decided('network');
  }
  if (hasStatusToken(lower, 404) && namesMissingModel(lower)) return decided('access_denied', 404);
  if (hasStatusToken(lower, 400) || hasStatusToken(lower, 404) || hasStatusToken(lower, 413)
    || hasStatusToken(lower, 422) || lower.includes('invalid_request_error')) {
    return decided('bad_request');
  }
  return none;
}

/** Reading order: status, then body, then transport code, then (last) prose. */
export function classifyProviderError(err: unknown): ProviderErrorFacts {
  if (!err || (typeof err !== 'object' && typeof err !== 'string')) {
    return classifyProviderErrorText(String(err ?? ''));
  }
  if (typeof err === 'string') return classifyProviderErrorText(err);

  const e = err as Record<string, unknown>;
  const status = readStatus(e);
  const providerType = readProviderType(e);
  const transportCode = readTransportCode(e);
  const retryAfterSeconds = readRetryAfter(e);
  const message = typeof e.message === 'string' ? e.message : '';

  if (status !== null) {
    let cls = statusToClass(status, providerType);
    // A 400 naming the money is not our request's fault: Anthropic bills an empty account as a 400.
    if (cls === 'bad_request' && status === 400 && namesMoney(message.toLowerCase())) cls = 'quota';
    if (status === 404 && namesMissingModel(`${message} ${String(e.code)}`.toLowerCase())) cls = 'access_denied';
    return {
      class: cls,
      status,
      providerType,
      transportCode: null,
      retryAfterSeconds,
      basis: providerType ? 'body' : 'status',
    };
  }

  if (transportCode !== null) {
    return {
      class: 'network', status: null, providerType, transportCode,
      retryAfterSeconds, basis: 'transport',
    };
  }

  // No status and no transport code: a structured body may still name the provider, tried before prose.
  if (providerType) {
    const t = providerType.toLowerCase();
    // Checked BEFORE byType: the prose table matches "timeout" in this error's own message
    // and would misclassify it 'network'; it earns none of the ternary's remedies.
    if (t === DECLARED_PATIENCE_EXCEEDED_CODE) {
      return {
        class: 'declared_patience_exceeded', status: null, providerType, transportCode: null,
        retryAfterSeconds, basis: 'body',
      };
    }
    const byType: ProviderErrorClass | null =
      t.includes('rate_limit') ? 'rate_limit'
        : t.includes('overloaded') ? 'overloaded'
          : t.includes('authentication') ? 'auth'
            : t.includes('permission') ? 'access_denied'
              : t.includes('insufficient') || t.includes('billing') ? 'quota'
                : t.includes('invalid_request') ? 'bad_request'
                  : t.includes('api_error') ? 'server'
                    : null;
    if (byType) {
      return {
        class: byType, status: null, providerType, transportCode: null,
        retryAfterSeconds, basis: 'body',
      };
    }
  }

  const fromText = classifyProviderErrorText(message);
  return { ...fromText, providerType, retryAfterSeconds };
}

/** Carried facts first, classification second: one question, one answer, after any failed model call.
 *  Never `instanceof AgentError`: errors.ts imports this module; naming the class closes a cycle. */
export function providerFactsOf(err: unknown): ProviderErrorFacts {
  const carried = (err as { provider?: unknown } | null | undefined)?.provider;
  if (carried && typeof carried === 'object' && typeof (carried as { class?: unknown }).class === 'string') {
    return carried as ProviderErrorFacts;
  }
  return classifyProviderError(err);
}

export function providerClassOf(err: unknown): ProviderErrorClass {
  return providerFactsOf(err).class;
}
