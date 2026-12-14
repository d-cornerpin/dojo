// A watch is a column on a schedule that starts its runs instead of only the clock.
// Watches are read on the scheduler tick's chain, once when set up, and (words) on each inbound message.

import { v4 as uuidv4 } from 'uuid';
import { outsideSpan, stripOutsideMarks, stripInboundChannelMarker, type InboundMeta } from '@dojo/shared';
import { getDb } from '../db/connection.js';
import { armDormant } from '../work/next-run.js';
import { patchWork } from '../work/tracker-store.js';
import { noteUnsettled } from '../work/store.js';
import { exitStatusOf } from '../work/command-status.js';
import { tsToMs, scheduleRowColumns, taskScope } from '../work/tracker-view.js';
import { fencedWords } from '../tracker/owner-words.js';
import { calculateNextRun, scheduledTaskFromRow } from './engine.js';
import { maskClock } from '../agent/v2/repeat-rule.js';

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

/** A phrase matches when each of its words is in the text as a whole word, any case. */
const hasPhrase = (text: string, phrase: string): boolean => phrase.split(/\s+/).filter(Boolean).every((w) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'iu').test(text));

/** Arm each waiting words cue of the message's agent whose words came up in that message; never throws. */
export function armWordCues(messageId: string, meta: InboundMeta): void {
  try {
    const msg = getDb().prepare('SELECT agent_id, content FROM messages WHERE id = ?').get(messageId) as { agent_id: string; content: string } | undefined;
    if (!msg) return;
    const cues = getDb().prepare(`SELECT w.id, w.watch_json FROM work w WHERE ${taskScope('w')} AND w.agent_id = ? AND json_extract(w.watch_json, '$.kind') = 'words' AND w.schedule_status = 'waiting' AND w.next_run_at IS NULL LIMIT 50`)
      .all(msg.agent_id) as Array<{ id: string; watch_json: string }>;
    // The message's own words, never the platform's lines around them, plus who sent it.
    const words = fencedWords(msg.content) ?? stripInboundChannelMarker(msg.content);
    const haystack = `${words} ${meta.senderName ?? ''} ${meta.sender ?? ''}`;
    const quote = outsideSpan(words.replace(/\s+/g, ' ').trim().slice(0, 200));
    for (const cue of cues) {
      const parsed = parseWatch(JSON.parse(cue.watch_json));
      if (parsed.ok && parsed.watch.kind === 'words' && parsed.watch.words.some((p) => hasPhrase(haystack, p))) {
        armNow(cue.id, `It came up in a message from ${meta.senderName ?? meta.sender ?? 'someone'}: ${quote}`);
      }
    }
  } catch { /* a cue that cannot be matched never stops the inbound record */ }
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
  const w = parsed.watch;
  const holder = String(row.assigned_to);
  // A page is outside text and is fenced; a command's output is the agent's own.
  if (w.kind === 'page') return compareRead(row, seen, await readPage(holder, w.url), outsideSpan);
  if (w.kind === 'command') return compareRead(row, seen, await readCommand(holder, w.script), (d) => d);
  throw new Error(`no reader for a ${kind} watch yet`);
}

export const scheduleRow = (taskId: string): Record<string, unknown> | undefined =>
  getDb().prepare(`SELECT ${scheduleRowColumns('w')} FROM work w WHERE w.id = ?`).get(taskId) as Record<string, unknown> | undefined;

/** Read a new page or command watch at once: its baseline, or why it cannot check, said in the turn that set it up. */
export async function firstRead(taskId: string): Promise<string> {
  const failed = (error: string): string => `Watching: the first check failed (${error}); it is checked again on the schedule.`;
  try {
    const { seen } = await checkWatch(scheduleRow(taskId) ?? {});
    noteUnsettled(patchWork(taskId, { watch_seen: JSON.stringify(seen) }), 'watch: first read', { taskId });
    if (seen.error) return failed(seen.error);
    return `Watching: first read ${(seen.text ?? '').split('\n').filter((l) => l.trim()).length} lines; you are woken only when it changes.`;
  } catch (err) {
    return failed(err instanceof Error ? err.message : String(err));
  }
}

/** The first read is the baseline; later reads fire with the changed lines or re-arm; a failed read is never stored. */
function compareRead(row: Record<string, unknown>, seen: Seen, read: { text: string } | { error: string }, wrap: (diff: string) => string): { fire: string; seen: Seen } | { rearmAt: number | null; seen: Seen } {
  const at = Date.now();
  if ('error' in read) return { rearmAt: nextCheckAt(row), seen: { ...seen, error: read.error, at } };
  const text = read.text.slice(0, 32_000);
  const diff = seen.text === undefined ? '' : changedLines(seen.text, text);
  if (!diff) return { rearmAt: nextCheckAt(row), seen: { ...seen, text: seen.text ?? text, error: undefined, at } };
  return { fire: 'What changed since the last check:\n' + wrap(diff), seen: { text, at } };
}

/** The command's output through the one tool door, with the holder's ordinary permissions. */
async function readCommand(holder: string, script: string): Promise<{ text: string } | { error: string }> {
  const { executeTool, toolResultOf } = await import('../agent/tools/index.js');
  const o = toolResultOf(await executeTool(holder, { id: uuidv4(), name: 'shell', arguments: { script } }));
  if (o.isError) return { error: o.content.split('\n')[0] ?? o.content };
  const status = exitStatusOf(o.content);
  return status === 'exit 0' ? { text: o.content } : { error: status };
}

/** The next check on the schedule the agent set. */
function nextCheckAt(row: Record<string, unknown>): number | null {
  return tsToMs(calculateNextRun(scheduledTaskFromRow(row, { last_run_at: new Date().toISOString(), next_run_at: null })));
}

/** The page's text with no model call; any answer that is not a page is an error and is never stored. */
async function readPage(holder: string, url: string): Promise<{ text: string } | { error: string }> {
  const { webFetch } = await import('../agent/web-tools.js');
  const raw = await webFetch(holder, { url, maxTokens: 8000 });
  if (!raw.startsWith('Fetched from ')) return { error: raw.split('\n')[0] ?? raw };
  return { text: stripOutsideMarks(raw.split('\n').slice(2).join('\n')) };
}

/** The lines removed ("- ") then added ("+ ") between two reads, compared with the clock masked; '' when none. */
export function changedLines(before: string, after: string): string {
  const lines = (t: string): string[] => t.split('\n').map((l) => l.trim()).filter(Boolean);
  const [b, a] = [lines(before), lines(after)];
  const [bm, am] = [new Set(b.map(maskClock)), new Set(a.map(maskClock))];
  const changed = [...b.filter((l) => !am.has(maskClock(l))).map((l) => `- ${l}`), ...a.filter((l) => !bm.has(maskClock(l))).map((l) => `+ ${l}`)];
  return changed.length > 40 ? [...changed.slice(0, 40), `... and ${changed.length - 40} more changed lines`].join('\n') : changed.join('\n');
}
