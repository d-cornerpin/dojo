// The owner's own words, pasted by the engine and never retyped by the model: a summary carries the model's
// cites (`said:#N`, the owner's message seq), and the engine replaces each grounded cite with the stored words
// and removes each ungrounded one. The words are blanked (`redactText`) as they are read, before they are cut;
// the summary's door (`summarize.ts`) blanks the whole finished text, the model's own words among them.

import { getDb } from '../db/connection.js';
import { messageIdAtSeq } from './served-ask.js';
import { getMessagesByIds } from './store.js';
import { scrubTechniqueContentForSummary } from './compaction.js';
import { removeEnginedDates } from './summary-dates.js';
import { contentBlocksOf, keptRowText } from './kept-row-view.js';
import { charBoundary } from './tool-result-view.js';
import { redactText } from '../inspect/redact.js';
import { isStandingInstruction } from '../vault/entry-source.js';

export const OWNER_WORDS_MARK = '(word for word: "';

/** A quote an earlier summary already carried: the mark, the words, then `")` or `" history_get id=<id>)`. */
const QUOTE = /\(word for word: "([^"]*)"(?: history_get id=[^)]*)?\)/g;
/** The model's cite: any word before the colon (`said:#12`, or a weak model's `cmt:#12`); the digits capture. */
const CITE = /\b[a-z]+:#(\d+)/g;

/** Rewrite every match: `plan` returns the replacement, or null to remove the span and the one space in front of it. */
function rewriteSpans(text: string, re: RegExp, plan: (m: RegExpExecArray) => string | null): string {
  re.lastIndex = 0;
  let out = '';
  let last = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const replacement = plan(m);
    const from = replacement === null && text[m.index - 1] === ' ' ? m.index - 1 : m.index;
    out += text.slice(last, from) + (replacement ?? '');
    last = m.index + m[0].length;
  }
  return out + text.slice(last);
}

/** The owner's stored words for this seq, as a finished quote, or null when no row grounds them. */
function ownerWordsQuote(agentId: string, seq: number): string | null {
  try {
    const id = messageIdAtSeq(getDb(), agentId, seq);
    const row = id ? getMessagesByIds([id])[0] : undefined;
    if (!row || row.origin?.kind !== 'user' || row.origin.relation !== 'owner') return null;
    const scrubbed = scrubTechniqueContentForSummary(row.content);
    const blocks = contentBlocksOf(scrubbed);
    const words = redactText(blocks ? keptRowText(blocks) ?? '' : scrubbed, [agentId]).replace(/\s+/g, ' ').trim();
    if (!words) return null;
    return words.length <= 300
      ? `${OWNER_WORDS_MARK}${words}")`
      : `${OWNER_WORDS_MARK}${words.slice(0, charBoundary(words, 300, 'back'))}..." history_get id=${row.id})`;
  } catch {
    return null;   // a failing read grounds nothing: the cite goes, the line stays
  }
}

export function pasteOwnerWords(text: string, input: string, agentId: string): string {
  const grounded = removeEnginedDates(input);
  // Pass 1: a quote whose words the input does not hold was never the owner's; it goes, the line stays.
  const checked = rewriteSpans(text, QUOTE, (m) => (grounded.includes(m[1]) ? m[0] : null));
  // Pass 2: a cite counts only when the input holds `said:#N` on its own (not as a prefix of a longer number).
  const pasted = rewriteSpans(checked, CITE, (m) => {
    if (!new RegExp(`said:#${m[1]}(?!\\d)`).test(input)) return null;
    return ownerWordsQuote(agentId, parseInt(m[1], 10));
  });
  // Pass 3: a model that cited nothing, or a merge that dropped a quote, must not lose his words: every standing
  // instruction the input cites and every quote the input holds joins the summary on its own line when it lacks it.
  let out = pasted;
  const add = (label: string, quote: string) => { if (!out.includes(quote)) out += `\n${label}${quote}`; };
  for (const m of input.matchAll(/said:#(\d+)/g)) {
    const quote = ownerWordsQuote(agentId, parseInt(m[1], 10));
    if (quote !== null && isStandingInstruction(quote)) add(`The owner's standing instruction `, quote);
  }
  for (const m of input.matchAll(QUOTE)) add(`The owner's words `, m[0]);
  return out;
}
