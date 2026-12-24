// A leaf: imports nothing, so brokers can import this without a cycle.

export type Verdict =
  | { readonly allowed: true; readonly rule: string }
  | {
      readonly allowed: false;
      readonly rule: string;
      /** The agent-facing reason, worded as the guard it replaced worded it. */
      readonly reason: string;
      /** null renders via permissionDeniedMessage; the turn reads the refusal's errorCode, never this prefix. */
      readonly blockedMessage: string | null;
    };

export function allow(rule: string): Verdict {
  return { allowed: true, rule };
}

export function deny(
  rule: string,
  reason: string,
  blockedMessage: string | null = null,
): Verdict {
  return { allowed: false, rule, reason, blockedMessage };
}
