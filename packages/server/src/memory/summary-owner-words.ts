// The owner's own words, pasted by the engine and never retyped by the model: a summary carries the model's
// cites (`said:#N`, the owner's message seq), and the engine replaces each grounded cite with the stored,
// redacted words and removes each ungrounded one. The model cannot invent the owner's voice here.

import { getDb } from '../db/connection.js';
import { messageIdAtSeq } from './served-ask.js';
import { getMessagesByIds } from './store.js';
import { scrubTechniqueContentForSummary } from './compaction.js';
import { contentBlocksOf, keptRowText } from './kept-row-view.js';
import { charBoundary } from './tool-result-view.js';
import { redactText } from '../inspect/redact.js';

export const OWNER_WORDS_MARK = '(word for word: "';

/** A quote an earlier summary already carried: the mark, the words, then `")` or `" history_get id=<id>)`. */
const QUOTE = /\(word for word: "([^"]*)"(?: history_get id=[^)]*)?\)/g;
const CITE = /said:#(\d+)/g;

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

export function pasteOwnerWords(text: string, input: string, agentId: string): string {
  // Pass 1: a quote whose words the input does not hold was never the owner's; it goes, the line stays.
  const checked = rewriteSpans(text, QUOTE, (m) => (input.includes(m[1]) ? m[0] : null));
  // Pass 2: a cite counts only when the input holds `said:#N` on its own (not as a prefix of a longer number).
  return rewriteSpans(checked, CITE, (m) => {
    if (!new RegExp(`said:#${m[1]}(?!\\d)`).test(input)) return null;
    try {
      const id = messageIdAtSeq(getDb(), agentId, parseInt(m[1], 10));
      const row = id ? getMessagesByIds([id])[0] : undefined;
      if (!row || row.origin?.kind !== 'user' || row.origin.relation !== 'owner') return null;
      const scrubbed = scrubTechniqueContentForSummary(row.content);
      const blocks = contentBlocksOf(scrubbed);
      let words = blocks ? keptRowText(blocks) ?? '' : scrubbed;
      words = redactText(words, [agentId]).replace(/\s+/g, ' ').trim();
      if (!words) return null;
      return words.length <= 300
        ? `${OWNER_WORDS_MARK}${words}")`
        : `${OWNER_WORDS_MARK}${words.slice(0, charBoundary(words, 300, 'back'))}..." history_get id=${row.id})`;
    } catch {
      return null;   // a failing read grounds nothing: the cite goes, the line stays
    }
  });
}
