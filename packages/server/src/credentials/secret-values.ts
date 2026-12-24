// The credential values each agent handled (a declared secret field, a saved login filled into a call), held in
// memory so every copy the engine writes out is blanked. A saved login reaches a call only by its name, filled in
// as the call runs (`secret-fields.ts`), so no value is ever put back into the conversation.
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

/** Every value this agent handled becomes the placeholder; unmatched input is returned as is. */
export function redactHandedCredentials(agentId: string, text: string, withFilled = false): string {
  const held = new Set([...(handedCredentialValues.get(agentId) ?? []), ...(withFilled ? filledValues.get(agentId) ?? [] : [])]);
  if (held.size === 0 || !text) return text;
  let out = text;
  // Longest first, so a value that contains another is never half-blanked.
  for (const secret of [...held].sort((a, b) => b.length - a.length)) {
    if (out.includes(secret)) out = out.split(secret).join(REDACTED_CREDENTIAL);
  }
  return out;
}

/** Test seam: forget everything known about one agent (or all of them). */
export function forgetHandedCredentialValues(agentId?: string): void {
  if (agentId === undefined) { handedCredentialValues.clear(); filledValues.clear(); }
  else { handedCredentialValues.delete(agentId); filledValues.delete(agentId); }
}
