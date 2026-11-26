// Deterministic, never a model (decide-never-touches-a-safety-gate.test.ts pins that no import reaches the
// decision code); a model could be an extra net, never the replacement: injected entry content can steer it.
import { PATTERNS, secretOf } from '../techniques/scrub.js';

// Credentials live in the encrypted store, never the vault. A false positive only re-routes the agent to
// credential_add; a false negative would leak a secret into the vault. Every shape the exporter blanks is
// refused, and a looser key/value rule besides.
const LOOSE_KEY_VALUE = /(?<![A-Za-z0-9])(?:api[_-]?key|api[_-]?secret|access[_-]?key|secret[_-]?key|client[_-]?secret|private[_-]?key|auth[_-]?token|bearer[_-]?token|refresh[_-]?token|access[_-]?token|session[_-]?token|secret|password|passwd|pwd)\s*[:=]\s*['"]?[A-Za-z0-9_+/=.~!@#$%^&*-]{8,}/i;

export function detectCredentialContent(content: string): string | null {
  for (const p of PATTERNS) {
    for (const m of content.matchAll(p.regex)) {
      if (secretOf(p, m[0], [...m.slice(1), m.index, content]) !== null) return p.name;
    }
  }
  return LOOSE_KEY_VALUE.test(content) ? 'credential-shaped key/value' : null;
}
