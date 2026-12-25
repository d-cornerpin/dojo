// What a relative date in a summary MEANT is arithmetic on the row's recorded instant, which the engine holds and a
// small model works out wrongly, so the engine writes the real day beside the phrase. A phrase that can mean two
// days gets both written: the engine never states a day it cannot know. After the model has written, the same
// engine settles the summary's phrases against the dates it wrote in the input.

import { normalizeCreatedAtUtc } from './message-stamp.js';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const NUMBER_WORDS: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
/** Days from D for the phrases that name one day by themselves; their keys are the phrases, in no particular order. */
const DAY_SHIFTS: Record<string, number> = { today: 0, tonight: 0, tomorrow: 1, yesterday: -1, 'the day after tomorrow': 2 };

// Whole words, any case, over exactly the phrases above.
const PHRASES = String.raw`(?:${keysLongestFirst(DAY_SHIFTS)}|in (?:\d+|${keysLongestFirst(NUMBER_WORDS)}) (?:days?|weeks?)`
  + String.raw`|(?:(?:last|next|this|on) )?(?:${WEEKDAYS.join('|')}))`;
// A forward-looking word earlier in the same sentence: only then is "in <n> days" a day and not a length of time.
const LOOKS_FORWARD_RE = /(?:\bwill|['’]ll|\bgoing to)\b[^.!?\n]*$/i;
// A weekday after "every" or "each", alone or later in its list ("every Monday and Thursday").
const REPEATS_RE = new RegExp(String.raw`\b(?:every|each) (?:(?:other|and|or|${WEEKDAYS.join('|')}),? )*$`, 'i');
const RANGE_END_RE = new RegExp(String.raw`\b(?:${WEEKDAYS.join('|')}) (?:to|through) $`, 'i');
const RANGE_START_RE = new RegExp(String.raw`^ (?:to|through) (?:${WEEKDAYS.join('|')})\b`, 'i');
// The tail leaves a phrase that already carries a date (a bracket opening with a digit) alone.
const RELATIVE_DATE_RE = new RegExp(String.raw`\b${PHRASES}\b(?!\s*\(\d)`, 'gi');
// The bracket the engine writes beside a phrase: group 1 the day(s) inside; `ENGINED_DATE_RE` reuses it so the two cannot drift apart.
const ENGINED_BRACKET = String.raw` \((\d{4}-\d{2}-\d{2}(?: or \d{4}-\d{2}-\d{2})?)\)`;
// A phrase carrying the engine's form in the input: group 1 the phrase, group 2 the day(s) inside.
const ENGINED_DATE_RE = new RegExp(String.raw`\b(${PHRASES})\b${ENGINED_BRACKET}`, 'gi');
/** The owner's pasted words (`summary-owner-words.ts`): the mark, then `words` (which may hold double quotes) up to
 *  the first `")` or `" history_get id=<id>)`. */
export const ownerQuoteSpan = (words: string): string => String.raw`\(word for word: "${words}"(?: history_get id=[^)]*)?\)`;
/** The words of one span: never the mark itself, so a quote the model left open cannot run into the next one. */
export const QUOTED_WORDS = String.raw`(?:(?!\(word for word: ").)*?`;
// One pass over a written summary: the quote alternative swallows the owner's words whole, so a phrase inside is
// never touched; group 1 is a phrase, group 2 any bracket beside it.
const WRITTEN_PHRASE_RE = new RegExp(String.raw`${ownerQuoteSpan(QUOTED_WORDS)}|\b(${PHRASES})\b(?: \(([^()]*)\))?`, 'gi');

/** `text` with each phrase above followed by the day it meant: `(YYYY-MM-DD)`, or both days when the phrase can
 *  mean two. An instant that cannot be read leaves `text` unchanged. */
export function writeRealDatesForSummary(text: string, createdAt: string): string {
  const instant = new Date(normalizeCreatedAtUtc(createdAt) ?? Number.NaN);
  if (Number.isNaN(instant.getTime())) return text;
  const day = new Date(instant.getFullYear(), instant.getMonth(), instant.getDate());   // D, the message's local day
  return text.replace(RELATIVE_DATE_RE, (phrase, at: number) => {
    const shifts = namesADay(phrase, at, text) ? shiftsFor(phrase.toLowerCase(), day) : [];
    return shifts.length === 0 ? phrase : `${phrase} (${shifts.map((n) => dayPart(day, n)).join(' or ')})`;
  });
}

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
const DATE = String.raw`(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,? )?(?:\d{4}-\d\d?-\d\d?|\d\d?/\d\d?(?:/\d{2,4})?|${MONTH} \d\d?(?:st|nd|rd|th)?|\d\d?(?:st|nd|rd|th)? ${MONTH})(?:,? \d{4})?`;
// A bracket that holds a date and nothing else: only that may be written over.
const DATE_ONLY_RE = new RegExp(String.raw`^${DATE}(?: or ${DATE})?$`, 'i');

/** The finished summary settled against the dates the engine wrote in the input: a phrase carrying no day (or a
 *  wrong one) gets the engine's form, the right form is left, and a phrase the input dates two ways, or not
 *  at all, stays as the model wrote it. The model's other words, and the owner's quotes, are untouched. */
export function settleSummaryDates(summary: string, input: string): string {
  const forms = new Map<string, string | null>();
  for (const m of input.matchAll(ENGINED_DATE_RE)) {
    const phrase = m[1].toLowerCase();
    forms.set(phrase, forms.has(phrase) && forms.get(phrase) !== m[2] ? null : m[2]);
  }
  return summary.replace(WRITTEN_PHRASE_RE, (span, phrase: string | undefined, bracket: string | undefined, at: number) => {
    const form = phrase === undefined || !namesADay(phrase, at, summary) ? undefined : forms.get(phrase.toLowerCase());   // a quote or no day: left
    if (!form || bracket === form) return span;
    const kept = bracket === undefined || DATE_ONLY_RE.test(bracket) ? '' : ` (${bracket})`;
    return `${phrase} (${form})${kept}`;
  });
}

/** The day(s) after D a phrase means, as day counts (negative looks back); none when nothing here knows the phrase. */
function shiftsFor(phrase: string, day: Date): number[] {
  if (phrase in DAY_SHIFTS) return [DAY_SHIFTS[phrase]];
  if (phrase.startsWith('in ')) {
    const [count, unit] = phrase.slice(3).split(' ');
    return [(NUMBER_WORDS[count ?? ''] ?? Number(count)) * (/^w/.test(unit ?? '') ? 7 : 1)];
  }
  const ahead = (WEEKDAYS.indexOf(phrase.slice(phrase.lastIndexOf(' ') + 1)) - day.getDay() + 7) % 7 || 7;
  if (phrase.startsWith('last')) return [-((7 - ahead) % 7 || 7)];            // the most recent such day before D
  // "next <weekday>" still inside D's own Monday-to-Sunday week can mean this week's day or next week's.
  if (phrase.startsWith('next')) return (day.getDay() + 6) % 7 + ahead <= 6 ? [ahead, ahead + 7] : [ahead];
  // a bare, "on" or "this" weekday does not say which side of D it fell on, so the day on or before D pairs with the next.
  return [-((7 - ahead) % 7), ahead];
}

/** Whether the phrase at `at` in `text` names a day. A possessive ("today's") does not; "in <n> days" does only after
 *  a forward-looking word in its sentence; a weekday does not when it repeats ("every Monday"), when it bounds a range
 *  ("Monday to Friday"), or in a name (a capitalised word follows it, or precedes it bare). */
function namesADay(phrase: string, at: number, text: string): boolean {
  const before = text.slice(0, at);
  const after = text.slice(at + phrase.length);
  if (/^['’]s\b/.test(after)) return false;
  if (/^in /i.test(phrase)) return LOOKS_FORWARD_RE.test(before);
  if (phrase.toLowerCase() in DAY_SHIFTS) return true;
  if (REPEATS_RE.test(before) || /^ (?!I\b)[A-Z]/.test(after)) return false;
  return phrase.includes(' ') || !(RANGE_END_RE.test(before) || RANGE_START_RE.test(after) || /\b[A-Z]\w* $/.test(before));
}

/** D moved by `n` days and printed `YYYY-MM-DD` from local getters, so a daylight-saving day keeps its own date. */
function dayPart(day: Date, n: number): string {
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate() + n);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((v) => String(v).padStart(2, '0')).join('-');
}

/** The keys of a table, longest first: an alternation tries them in that order, so no key hides inside a longer one. */
function keysLongestFirst(table: Record<string, number>): string {
  return Object.keys(table).sort((a, b) => b.length - a.length).join('|');
}
