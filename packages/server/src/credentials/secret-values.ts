// The credential values each agent handled (a declared secret field, a saved login filled into a call), held in
// memory so every copy the engine writes out is blanked. A saved login reaches a call only by its name, filled in
// as the call runs (`secret-fields.ts`), so no value is ever put back into the conversation. Beside them, the secrets
// of every saved login, whoever saved it, for the record of a sent message.
// This leaf imports nothing, so credentials/tools.ts can reach it without a cycle; secret-fields.ts re-exports it.

export const REDACTED_CREDENTIAL = '<redacted-credential>';

/** A saved login's name as the agent writes it: group 1 the service, group 2 the field, divided at the last dot. */
export const CREDENTIAL_NAME = /\{\{cred:([^{}"'\n]+)\.([^.{}"'\n]+)\}\}/g;
export const credentialName = (service: string, field: string): string => `{{cred:${service}.${field}}}`;
/** Whether the name written for this service and field reads back as the same two. */
export const canBeNamed = (service: string, field: string): boolean => {
  const read = new RegExp(`^${CREDENTIAL_NAME.source}$`).exec(credentialName(service, field));
  return read?.[1] === service && read[2] === field;
};

// Short values ("1", "on") never become scrub rules; structural redaction of declared fields has no such gate.
const MIN_REDACTABLE_CREDENTIAL_LEN = 6;

const handedCredentialValues = new Map<string, Set<string>>();
// Values filled into calls still at work, any length: one entry per hold, so a value two calls hold stays until both end.
const filledValues = new Map<string, string[]>();
const savedSecrets = new Set<string>();
// The words of a send whose record hides part of them, by the id of its row, so that two messages with different
// secrets are never taken for the same one. After a restart only the record is left.
const hiddenWords = new Map<string, string>();
export const noteWordsBehind = (rowId: string, words: string): void => { hiddenWords.set(rowId, words); };
export const wordsBehind = (rowId: string): string | undefined => hiddenWords.get(rowId);

/** A saved login's field whose name says it holds a secret; a user name, an address, a postal code or an unknown name does not. */
const SECRET_FIELD = /passw|pass.?(?:code|phrase)|pwd|(?<!(?:zip|post|postal|country|area)[ _-]?)code|key|token|secret|private|refresh|value|(?<![a-z])(?:pass|pin|otp)(?![a-z])/i;
const secretsIn = (v: unknown, secret = false): string[] => (v && typeof v === 'object'
  ? Object.entries(v).flatMap(([name, x]) => secretsIn(x, secret || SECRET_FIELD.test(name)))
  : secret && (typeof v === 'string' || typeof v === 'number') ? [String(v)] : []);

/** A login was saved or read back at start: its secrets of 4 characters or more join the set. */
export const noteSavedLogin = (credentials: Record<string, unknown>): void => {
  for (const v of secretsIn(credentials)) if (v.length >= 4) savedSecrets.add(v);
};
const wholeWord = (v: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_])${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'u');
/** The saved secrets long enough to be blanked anywhere, longest first. */
export const savedLoginSecrets = (): string[] =>
  [...savedSecrets].filter((v) => v.length >= MIN_REDACTABLE_CREDENTIAL_LEN).sort((a, b) => b.length - a.length);

function hold(agentId: string, values: readonly string[]): () => void {
  const held = filledValues.get(agentId) ?? [];
  filledValues.set(agentId, held);
  held.push(...values);
  let live = true;
  return () => {
    if (live) for (const v of values) held.splice(held.indexOf(v), 1);
    live = false;
  };
}

/** Hold the values one call filled in until the returned release runs; an empty value is never held. */
export const noteFilledValues = (agentId: string, values: string[]): (() => void) => hold(agentId, values.filter((v) => v.length > 0));
/** One more hold on every value the agent's calls hold now: a command moved to the background keeps them blanked. */
export const retainFilledValues = (agentId: string): (() => void) => hold(agentId, [...(filledValues.get(agentId) ?? [])]);

export function noteHandedCredentialValues(agentId: string, values: string[]): void {
  const keep = values.filter((v) => typeof v === 'string' && v.length >= MIN_REDACTABLE_CREDENTIAL_LEN);
  if (keep.length === 0) return;
  const held = handedCredentialValues.get(agentId) ?? new Set<string>();
  for (const v of keep) held.add(v);
  handedCredentialValues.set(agentId, held);
}

export function hasHandedCredentialValues(agentId: string): boolean {
  return (handedCredentialValues.get(agentId)?.size ?? 0) > 0;
}

/** Every value this agent handled becomes the placeholder; unmatched input is returned as is. `also` adds the values its
 *  calls hold now (`filled`), or for the record of a send every saved login's secrets (`record`), a short one only as a
 *  whole word. The `record` form never touches words that still go out. */
export function redactHandedCredentials(agentId: string, text: string, also?: 'filled' | 'record'): string {
  const more = also === 'filled' ? filledValues.get(agentId) ?? [] : also === 'record' ? savedSecrets : [];
  const held = new Set([...(handedCredentialValues.get(agentId) ?? []), ...more]);
  if (held.size === 0 || !text) return text;
  let out = text;
  // Longest first, so a value that contains another is never half-blanked.
  for (const secret of [...held].sort((a, b) => b.length - a.length)) {
    if (!out.includes(secret)) continue;
    const anywhere = also !== 'record' || secret.length >= MIN_REDACTABLE_CREDENTIAL_LEN;
    out = out.split(anywhere ? secret : wholeWord(secret)).join(REDACTED_CREDENTIAL);
  }
  return out;
}

/** Test seam: forget everything known about one agent (or all of them). */
export function forgetHandedCredentialValues(agentId?: string): void {
  if (agentId === undefined) { handedCredentialValues.clear(); filledValues.clear(); savedSecrets.clear(); hiddenWords.clear(); }
  else { handedCredentialValues.delete(agentId); filledValues.delete(agentId); }
}
