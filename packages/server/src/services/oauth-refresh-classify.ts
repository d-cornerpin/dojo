// Classifies a failed OAuth token refresh: terminal (dead refresh token or re-consent needed, so bench the account
// and tell the owner) or transient (5xx, throttling, clock skew, network blip, so keep it connected and retry).

/** Token-endpoint `error` codes a silent refresh can never recover from; the only codes that bench an account. */
const TERMINAL_OAUTH_REFRESH_ERRORS: ReadonlySet<string> = new Set([
  // The refresh token is invalid, expired or revoked (Microsoft folds its AADSTS expiry codes into this).
  'invalid_grant',
  'interaction_required',
  'consent_required',
  'login_required',
]);

/** Classify a FAILED refresh (`status` 0 for a network failure): 'terminal' only for an unmistakable dead account. */
export function classifyTokenRefreshFailure(status: number, body: string): 'terminal' | 'transient' {
  if (status >= 500) return 'transient';
  if (status === 429) return 'transient';

  // Only a 4xx with a recognized terminal error benches; a body that is not JSON with a string `error` stays transient.
  let code: string | null = null;
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed?.error === 'string') code = parsed.error.trim().toLowerCase();
  } catch {
    return 'transient';
  }
  if (code && TERMINAL_OAUTH_REFRESH_ERRORS.has(code)) return 'terminal';
  return 'transient';
}

/** Why a Reconnect must save nothing: the mailbox that signed in is not the card's, so it would take over the card's
 *  switches and approved senders. Null when it is the same one, or the card holds no mailbox. */
export function otherMailboxRefusal(onCard: string | null, signedIn: string): string | null {
  if (!onCard || onCard.toLowerCase() === signedIn.toLowerCase()) return null;
  return signedIn
    ? `You signed in as ${signedIn}, but this card is for ${onCard}, so nothing was changed. To connect ${signedIn}, use Add account.`
    : `The Dojo could not read which account signed in, so ${onCard} was not changed. Try Reconnect again.`;
}
