// A leaf: imports nothing but the brands in resolve.js, so brokers can import this without a cycle.

import type { ResolvedPath, ResolvedCommand, ResolvedArgv, ResolvedUrl } from './resolve.js';

export type BrokerEffect =
  | { readonly kind: 'fs_read' | 'fs_write'; readonly resource: ResolvedPath; readonly surface?: 'tool' | 'share' | 'list' }
  | { readonly kind: 'shell' | 'applescript'; readonly resource: ResolvedCommand }
  | { readonly kind: 'proc'; readonly resource: ResolvedArgv }
  | { readonly kind: 'net'; readonly resource: ResolvedUrl }
  | { readonly kind: 'spawn' };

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
