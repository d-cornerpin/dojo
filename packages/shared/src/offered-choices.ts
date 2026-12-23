const CHOICE_LINE_RE = /^\s*(\d+)[.)]\s+(.+)$/;
// A trailing parenthetical that starts with "recommend", e.g. "(recommended)" or "(my recommendation)".
const RECOMMEND_TAIL_RE = /\s*\((?:\w+\s+)?recommen\w*[^)]*\)\s*$/i;

/** The tap-to-send options of a message that offers numbered choices: the last run of consecutive
 *  numbered lines, numbered 1, 2, 3..., of 2 to 5 options each at most 80 characters. Either a "?"
 *  stands in the two non-empty lines before it, with at most one line after, or the line after it
 *  asks "Or ...?", with at most one more. Null when the message does not offer choices this way. */
export function offeredChoices(text: string): string[] | null {
  const lines = text.split('\n');
  let runEnd = -1;
  for (let i = 0; i < lines.length; i++) if (CHOICE_LINE_RE.test(lines[i])) runEnd = i;
  if (runEnd < 0) return null;
  let runStart = runEnd;
  while (runStart > 0 && CHOICE_LINE_RE.test(lines[runStart - 1])) runStart--;
  const options: string[] = [];
  for (let i = runStart; i <= runEnd; i++) {
    const m = CHOICE_LINE_RE.exec(lines[i]);
    if (!m) continue;
    if (Number(m[1]) !== options.length + 1) return null; // the run must number 1, 2, 3...
    options.push(m[2].replaceAll('**', '').replace(RECOMMEND_TAIL_RE, '').trim());
  }
  if (options.length < 2 || options.length > 5) return null;
  if (options.some((option) => option.length > 80)) return null;
  const after = lines.slice(runEnd + 1).filter((line) => line.trim());
  const closingOffer = /^[\s*_]*or\b.*\?/i.test(after[0] ?? ''); // "Or something else?"
  if (after.length > (closingOffer ? 2 : 1)) return null;
  const before = lines.slice(0, runStart).filter((line) => line.trim()).slice(-2);
  return closingOffer || before.some((line) => line.includes('?')) ? options : null;
}
