// The backchannel filter. Short acknowledgments ("yeah", "mhmm") are not prompts and would preempt the agent.
// The match is exact: "ok do that" passes through, bare "ok" does not. Imports nothing: voice and phone both ask here.

const BACKCHANNELS = new Set([
  'hm', 'hmm', 'hmmm', 'mhm', 'mhmm', 'mmhm', 'mmhmm', 'mm hmm', 'mm hm',
  'uh huh', 'uhuh', 'uhhuh',
  'yeah', 'yep', 'yup', 'ya', 'yah',
  'ok', 'okay', 'kay', 'k',
  'right', 'sure', 'got it', 'gotcha', 'understood', 'cool', 'nice',
  // Negations (no / nope / nah) are deliberately absent: a bare "no" is usually a real instruction, such
  // as stopping an action the agent just announced, so it always submits.
]);

export function isBackchannel(transcript: string): boolean {
  const cleaned = transcript
    .toLowerCase()
    .trim()
    .replace(/[.!?,;:]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!cleaned) return false;
  // Cap at 3 words so phrases like "got it cool" still match but "yeah do that" doesn't.
  if (cleaned.split(' ').length > 3) return false;
  return BACKCHANNELS.has(cleaned);
}

/** Does this text end with a question? A short "yeah" right after one is an answer, not an acknowledgment. */
export function endsWithQuestion(text: string): boolean {
  return text.trim().endsWith('?');
}
