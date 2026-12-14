const CHOICE_LINE_RE = /^\s*(\d+)[.)]\s+(.+)$/;
// A trailing parenthetical that starts with "recommend", e.g. "(recommended)" or "(my recommendation)".
const RECOMMEND_TAIL_RE = /\s*\((?:\w+\s+)?recommen\w*[^)]*\)\s*$/i;

/** The tap-to-send options of a message, when the agent asks a question and then lists numbered
 *  choices: the last run of consecutive numbered lines, numbered 1, 2, 3..., of 2 to 5 options
 *  each at most 80 characters, with a "?" among the two non-empty lines just before it and at
 *  most one non-empty line after it. Null when the message does not offer choices this way. */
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
  if (lines.slice(runEnd + 1).filter((line) => line.trim()).length > 1) return null;
  const before = lines.slice(0, runStart).filter((line) => line.trim()).slice(-2);
  return before.some((line) => line.includes('?')) ? options : null;
}
