// A reply denying a send that a receipt proves happened. Deliberately generous: the receipt ledger, not this text
// match, is the real gate.
// A bare "not yet" counts only with a delivery word present (DELIVERY_CONTEXT). A promise to send later denies nothing.
const DENIAL_PATTERNS: RegExp[] = [
  /\b(?:have\s*n['’]?t|have not|has\s*n['’]?t|has not|had\s*n['’]?t|did\s*n['’]?t|did not|not)\s+(?:yet\s+)?(?:actually\s+)?(?:\w+\s+){0,2}?(?:sent|texted|e-?mailed|messaged|forwarded|relayed|delivered|pinged|notified|shared)\b/i,
  /\b(?:sending|texting|e-?mailing|messaging|forwarding)\s+(?:it\s+|that\s+|them\s+)?(?:now|right now|in a\s+(?:sec|second|minute|moment))\b/i,
  /\b(?:still\s+)?(?:need to|have to)\s+(?:\w+\s+){0,2}?(?:send|text|e-?mail|message|forward|relay|deliver)\b/i,
  /\bno,?\s+not yet\b|\bnot yet\b/i,
];

const DELIVERY_CONTEXT = /\b(?:sent|send|sending|text|texted|texting|e-?mail|e-?mailed|message|messaged|forward|forwarded|deliver|delivered|relay|relayed|passed on|got it to|get it to)\b/i;

const DENIAL_RECIPIENT = /\b(?:to|for|with)\s+([A-Z][a-zA-Z]+)\b/;

export interface DenialDecision {
  denied: boolean;
  /** A named recipient in the denial text, or null (bare "not yet"). */
  recipient: string | null;
}

export function detectDeliveryDenial(input: { responseText: string | null }): DenialDecision {
  const text = input.responseText?.trim();
  if (!text || text.length < 2) return { denied: false, recipient: null };
  let matched = false;
  for (let i = 0; i < DENIAL_PATTERNS.length; i++) {
    const re = DENIAL_PATTERNS[i];
    if (!re.test(text)) continue;
    if (i === DENIAL_PATTERNS.length - 1 && !DELIVERY_CONTEXT.test(text)) continue;
    matched = true;
    break;
  }
  if (!matched) return { denied: false, recipient: null };
  const rm = DENIAL_RECIPIENT.exec(text);
  return { denied: true, recipient: rm?.[1] ?? null };
}
