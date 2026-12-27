// Is this transcript something a person said to the agent? A bare acknowledgement, a phantom phrase of the
// speech model, or the agent's own echo are not. Imports nothing: voice and phone both ask here.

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
  return BACKCHANNELS.has(cleaned);
}

/** Does this text ask anything? A short "yeah" after a question is an answer, not an acknowledgment. A "?" counts
 *  before a space, a closing mark or the end, so one inside a web address does not. */
export function asksQuestion(text: string): boolean {
  return /\?(?=[\s"'*_)\]”’]|$)/.test(text);
}

// Phrases the speech model invents in silence. A bare "thank you" and "bye" are real closings, not here.
const PHANTOMS = new Set([
  'thank you for watching', 'thanks for watching', 'thank you so much for watching',
  'please subscribe', 'subscribe', 'like and subscribe', 'you',
]);

export function isPhantom(t: string): boolean {
  const text = t.toLowerCase().trim();
  if (!text) return false;
  // Strip trailing punctuation, then collapse an exact repeat of one sentence into that sentence.
  const stripped = text.replace(/[.!?,;:]+$/g, '');
  const parts = stripped.split(/[.!?]/).map((part) => part.trim()).filter(Boolean);
  const phrase = parts.length > 0 && parts.every((part) => part === parts[0]) ? parts[0] : stripped;
  if (PHANTOMS.has(phrase)) return true;
  if (/^[\[(][^\])]*[\])]$/.test(text)) return true; // one bracketed tag, such as [BLANK_AUDIO]
  return /^[\s♪♫]+$/.test(text); // only music signs and spaces
}

// A negation the agent never said is the caller's own word, so these words can never be an echo.
const NEGATIONS = new Set(['no', 'nope', 'nah', 'not', "don't", 'dont', 'never', 'stop', 'cancel', 'wait']);

export function isEchoOf(heard: string, spoken: readonly string[]): boolean {
  const words = (text: string) => text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
  const heardWords = words(heard);
  if (heardWords.length < 4) return false;
  const spokenWords = new Set(spoken.flatMap(words));
  // A spoken "don't" the agent did not say is a real instruction, never a dropped echo.
  if (heardWords.some((word) => NEGATIONS.has(word) && !spokenWords.has(word))) return false;
  const shared = heardWords.filter((word) => spokenWords.has(word)).length;
  return shared / heardWords.length >= 0.9;
}
