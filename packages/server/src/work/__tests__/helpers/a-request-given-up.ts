// What the person who wrote was told, and turns that end with nothing said, on top of `a-request-handed-back.ts`.
import { testDb } from '../../../agent/v2/__tests__/helpers/reply-sender.js';
import { servedBy, turnEnds } from './a-request-handed-back.js';

/** Turns `from` to `to` each serve `id` and end with `exit`. */
export function turnsEnd(id: string, from: number, to: number, exit = 'no_reply_intended', extra: Parameters<typeof turnEnds>[2] = {}): void {
  for (let turn = from; turn <= to; turn++) { servedBy(id, turn); turnEnds(turn, exit, extra); }
}

/** The Dojo's failure lines, in the order written: channel, words and how each send stands. */
export const failureLines = (): Array<{ channel: string; to: string | null; text: string; outcome: string }> =>
  testDb().prepare(`SELECT channel, recipient_id AS 'to', json_extract(payload_json, '$.text') AS text, outcome FROM deliveries WHERE tool = 'gave-up' ORDER BY rowid`)
    .all() as Array<{ channel: string; to: string | null; text: string; outcome: string }>;
