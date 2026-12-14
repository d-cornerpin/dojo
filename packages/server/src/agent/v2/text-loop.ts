// A model stuck repeating itself: the one rule that decides when streamed answer text is a loop.

export const MODEL_TEXT_LOOP_ERROR = 'model repeated the same text';
export const MODEL_TEXT_LOOP_CODE = 'model_text_loop';

/** A loop: the last 60 characters occur at least 5 times without overlap, the stretch from the first of them to the
 *  end is at least half the text, and that stretch repeats with the gap between its first two occurrences. */
export function isLooped(text: string): boolean {
  if (text.length < 300) return false;
  const tail = text.slice(-60);
  let count = 0; let first = -1; let second = -1;
  for (let at = text.indexOf(tail); at !== -1; at = text.indexOf(tail, at + 60)) { if (first < 0) first = at; else if (second < 0) second = at; count++; }
  if (count < 5 || text.length - first < text.length / 2) return false;
  const gap = second - first;
  return text.slice(first + gap) === text.slice(first, text.length - gap);
}
