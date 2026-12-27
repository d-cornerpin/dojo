// Lays a list out in the room it is given; the rows that do not fit are counted, not named.

import { renderTokens } from './lanes.js';

export function unlistedThreadsLine(rest: ReadonlyArray<{ theySpokeLast: boolean }>): string {
  if (rest.length === 0) return '';
  const waiting = rest.filter((t) => t.theySpokeLast).length;
  return `\n… and ${rest.length} more thread${rest.length === 1 ? '' : 's'} not listed `
    + `(${waiting} where they messaged last), all of them in your history`;
}

/** The most rows that fit `roomTokens`; none when even the frame fills it (the count line still tells the truth). */
export function layOutInRoom(total: number, roomTokens: number | undefined, compose: (shown: number) => string): string {
  const cost = (text: string): number => renderTokens([{ role: 'user', content: text }]);
  const whole = compose(total);
  if (roomTokens === undefined || cost(whole) <= roomTokens) return whole;
  let lo = 0;
  let hi = total - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (cost(compose(mid)) <= roomTokens) lo = mid; else hi = mid - 1;
  }
  return compose(lo);
}
