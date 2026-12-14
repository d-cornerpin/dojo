// A watch is a column on a schedule that starts its runs instead of only the clock.
// Every reader of a watch is called from the scheduler tick's chain only.

import { armDormant } from '../work/next-run.js';

export type Watch =
  | { kind: 'page'; url: string }
  | { kind: 'command'; script: string }
  | { kind: 'words'; words: string[] }
  | { kind: 'calendar'; title: string; minutesBefore: number };

/** What the watch last saw (JSON in `watch_seen`). */
export interface Seen { text?: string; fired?: string[]; pending?: string; error?: string; at: number }

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function parseWatch(raw: unknown): { ok: true; watch: Watch } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'watch must be an object with a kind.' };
  const o = raw as Record<string, unknown>;
  switch (o.kind) {
    case 'page':
      return text(o.url) ? { ok: true, watch: { kind: 'page', url: o.url as string } } : { ok: false, error: 'A page watch needs url.' };
    case 'command':
      return text(o.script) ? { ok: true, watch: { kind: 'command', script: o.script as string } } : { ok: false, error: 'A command watch needs script.' };
    case 'words': {
      const words = Array.isArray(o.words) ? o.words.map(text).filter(Boolean) : [];
      return words.length > 0 && words.length === (o.words as unknown[]).length
        ? { ok: true, watch: { kind: 'words', words } }
        : { ok: false, error: 'A words watch needs words: a list of words or phrases.' };
    }
    case 'calendar':
      return { ok: true, watch: { kind: 'calendar', title: o.title as string, minutesBefore: o.minutesBefore as number } };
    default:
      return { ok: false, error: 'watch.kind must be one of page, command, words, calendar.' };
  }
}

/** The kind started by an event: between runs `next_run_at` is NULL and `schedule_status` stays `waiting`. */
export const DORMANT: ReadonlySet<Watch['kind']> = new Set(['words']);

export function describeWatch(w: Watch): string {
  switch (w.kind) {
    case 'page': return `Watches the page ${w.url}`;
    case 'command': return 'Watches the output of a command';
    case 'words': return `Waits for a message with: ${w.words.join(', ')}`;
    case 'calendar': return `Runs ${w.minutesBefore} minutes before meetings with "${w.title}"`;
  }
}

/** Arm a dormant routine with what set it off; the next scheduler tick fires it. */
export function armNow(taskId: string, pending: string): boolean {
  return armDormant(taskId, Date.now(), JSON.stringify({ pending, at: Date.now() }));
}

function seenOf(raw: unknown): Seen {
  try {
    const s = JSON.parse(String(raw)) as Seen | null;
    return s && typeof s === 'object' ? s : { at: 0 };
  } catch { return { at: 0 }; }
}

/** Read a watch row: fire with what it saw, or re-arm at a time (null: wait for a cue). */
export async function checkWatch(row: Record<string, unknown>): Promise<{ fire: string; seen: Seen } | { rearmAt: number | null; seen: Seen }> {
  const parsed = parseWatch(JSON.parse(String(row.watch_json)));
  if (!parsed.ok) throw new Error(parsed.error);
  const seen = seenOf(row.watch_seen);
  const { kind } = parsed.watch;
  if (DORMANT.has(kind)) return { fire: seen.pending ?? '', seen: { ...seen, pending: undefined, at: Date.now() } };
  throw new Error(`no reader for a ${kind} watch yet`);
}
