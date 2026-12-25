// A watch is a column on a schedule that starts its runs instead of only the clock.
// Watches are read on the scheduler tick's chain, once when set up, and (words) on each inbound message.

import { v4 as uuidv4 } from 'uuid';
import { fenceExternal, stripOutsideMarks, stripInboundChannelMarker, type InboundMeta } from '@dojo/shared';
import { getDb } from '../db/connection.js';
import { armDormant, clearLiveSchedule } from '../work/next-run.js';
import { patchWork } from '../work/tracker-store.js';
import { noteUnsettled } from '../work/store.js';
import { exitStatusOf } from '../work/command-status.js';
import { tsToMs, scheduleRow, taskScope } from '../work/tracker-view.js';
import { fencedWords } from '../tracker/owner-words.js';
import { nameOf } from '../healer/owner-notices.js';
import { KIND_OF } from '../tools/inbound-fences.js';
import type { SentMail } from '../tools/unified-read.js';
import { writeTaskLog } from '../tracker/task-log.js';
import { calculateNextRun, scheduleEnded, scheduledTaskFromRow, type ScheduledTask } from './engine.js';

export type Watch =
  | { kind: 'page'; url: string }
  | { kind: 'command'; script: string }
  | { kind: 'words'; words: string[] }
  | { kind: 'calendar'; title: string; minutesBefore: number }
  | { kind: 'no_reply'; person: string; subject?: string; mail?: SentMail };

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
      return text(o.title) && Number.isInteger(o.minutesBefore) && (o.minutesBefore as number) >= 1 && (o.minutesBefore as number) <= 1440
        ? { ok: true, watch: { kind: 'calendar', title: o.title as string, minutesBefore: o.minutesBefore as number } }
        : { ok: false, error: 'A calendar watch needs title (words in the meeting\'s name) and minutesBefore (1 to 1440).' };
    case 'no_reply':
      return /^[^\s@"()<>,]+@[^\s@"()<>,]+$/.test(text(o.person))
        ? { ok: true, watch: { kind: 'no_reply', person: text(o.person).toLowerCase(), subject: text(o.subject) || undefined, mail: o.mail as SentMail | undefined } }
        : { ok: false, error: 'A no_reply watch needs person: the email address of the one who owes the answer.' };
    default:
      return { ok: false, error: 'watch.kind must be one of page, command, words, calendar, no_reply.' };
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
    case 'no_reply': return `Runs only if ${w.person} has not answered the mail "${w.mail?.subject ?? w.subject ?? ''}" by then`;
  }
}

/** Arm a dormant routine with what set it off; the next scheduler tick fires it. */
export function armNow(taskId: string, pending: string): boolean {
  return armDormant(taskId, Date.now(), JSON.stringify({ pending, at: Date.now() }));
}

/** Stop a watch whose schedule has ended: keep what it last checked, disarm through the one writer, and say so on the trail. */
export function stopEndedWatch(taskId: string, seen?: Seen): void {
  if (seen) noteUnsettled(patchWork(taskId, { watch_seen: JSON.stringify(seen) }), 'scheduler: watch check kept', { taskId });
  if (!clearLiveSchedule(taskId)) return;
  writeTaskLog({ taskId, fromEntity: 'engine', entryKind: 'auto_sweep', actionTaken: "the watch's schedule ended", reason: 'the schedule had no next check left, so it is closed' });
}

/** True when the schedule was still live at its start and has ended since: the watch must not start another run.
 * An end already past at the start leaves the watch its one promised run: that schedule never began, so it cannot have run out. */
function endedWhileLive(t: ScheduledTask): boolean {
  if (!scheduleEnded(t)) return false;
  const born = tsToMs(t.scheduled_start);
  return born === null || !scheduleEnded(t, undefined, born);
}

/** A phrase matches when each of its words is in the text as a whole word, any case. */
const hasPhrase = (text: string, phrase: string): boolean => phrase.split(/\s+/).filter(Boolean).every((w) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'iu').test(text));

/** Arm each waiting words cue of the message's agent whose words came up in that message; never throws. */
export function armWordCues(messageId: string, meta: InboundMeta): void {
  // A cue means "when someone else brings it up", so the owner's own words never arm one.
  if (meta.relation === 'owner') return;
  try {
    const msg = getDb().prepare('SELECT agent_id, content FROM messages WHERE id = ?').get(messageId) as { agent_id: string; content: string } | undefined;
    if (!msg) return;
    const cues = getDb().prepare(`SELECT w.id, w.watch_json FROM work w WHERE ${taskScope('w')} AND w.agent_id = ? AND json_extract(w.watch_json, '$.kind') = 'words' AND w.schedule_status = 'waiting' AND w.next_run_at IS NULL`)
      .all(msg.agent_id) as Array<{ id: string; watch_json: string }>;
    // The message's own words, never the platform's lines around them, plus who sent it.
    const words = fencedWords(msg.content) ?? stripInboundChannelMarker(msg.content);
    const haystack = `${words} ${meta.senderName ?? ''} ${meta.sender ?? ''}`;
    const from = meta.senderName ?? meta.sender ?? 'someone';
    const quote = fenceExternal(KIND_OF[meta.channel] ?? 'text message', from, words.replace(/\s+/g, ' ').trim().slice(0, 200));
    for (const cue of cues) {
      const parsed = parseWatch(JSON.parse(cue.watch_json));
      if (parsed.ok && parsed.watch.kind === 'words' && parsed.watch.words.some((p) => hasPhrase(haystack, p))) {
        // A cue whose live schedule ran out is closed, not armed: it never starts another run.
        const task = scheduleRow(cue.id);
        if (task && endedWhileLive(scheduledTaskFromRow(task))) stopEndedWatch(cue.id);
        else armNow(cue.id, `It came up in a message from ${from}:\n${quote}`);
      }
    }
  } catch { /* a cue that cannot be matched never stops the inbound record */ }
}

export function seenOf(raw: unknown): Seen {
  try {
    const s = JSON.parse(String(raw)) as Seen | null;
    return s && typeof s === 'object' ? s : { at: 0 };
  } catch { return { at: 0 }; }
}

/** `answered`: the reply came, so nothing is left to run. */
type Checked = { fire: string; seen: Seen } | { rearmAt: number | null; seen: Seen } | { answered: string; seen: Seen };

/** Check a watch row: fire with what it saw, or re-arm at a time (null: wait for a cue). A run asked for while the
 *  read went on starts one too, as one asked for before it does. */
export async function checkWatch(row: Record<string, unknown>): Promise<Checked> {
  const r = await readWatch(row);
  const asked = seenOf(scheduleRow(String(row.id))?.watch_seen).pending;
  return asked && !('fire' in r) ? { fire: asked, seen: r.seen } : r;
}

async function readWatch(row: Record<string, unknown>): Promise<Checked> {
  const parsed = parseWatch(JSON.parse(String(row.watch_json)));
  if (!parsed.ok) throw new Error(parsed.error);
  const seen = seenOf(row.watch_seen);
  const { kind } = parsed.watch;
  // A set `pending` (a words cue, a run asked for) starts a run for any kind.
  if (DORMANT.has(kind) || seen.pending) return { fire: seen.pending ?? '', seen: { ...seen, pending: undefined, at: Date.now() } };
  // A schedule that ran out while live reads nothing more: no re-arm time closes the watch.
  if (endedWhileLive(scheduledTaskFromRow(row))) return { rearmAt: null, seen };
  const w = parsed.watch;
  const holder = String(row.assigned_to);
  // A page is outside text and is fenced; a command's output is the agent's own.
  if (w.kind === 'page') return compareRead(row, seen, await readPage(holder, w.url), (diff) => fenceExternal('web page', w.url, diff));
  if (w.kind === 'command') return compareRead(row, seen, await readCommand(holder, w.script), (d) => d);
  if (w.kind === 'no_reply') return readReply(holder, w, seen);
  return readCalendar(holder, w as Extract<Watch, { kind: 'calendar' }>, seen);
}

/** On its day: ended when the person wrote in the conversation since the mail, automatic mail aside; else a run. */
async function readReply(holder: string, w: Extract<Watch, { kind: 'no_reply' }>, seen: Seen): Promise<Checked> {
  const { mailSince } = await import('../tools/unified-read.js');
  const at = Date.now();
  const r = w.mail ? await mailSince(holder, nameOf(holder), w.mail) : { ok: false as const, error: 'the mail it waits on was not saved' };
  if (!r.ok) return { rearmAt: at + LOOK_AGAIN_MS, seen: { ...seen, error: r.error, at } };
  if (r.mails.some((m) => m.from === w.person && !m.automatic)) return { answered: `${w.person} answered, so there is nothing to follow up`, seen: { at } };
  const since = r.mails.map((m) => `${m.from}${m.automatic ? ' (automatic)' : ''}`).join(', ');
  return { fire: `${w.person} has not answered this mail in its conversation: ${fenceExternal('email', w.person, `"${w.mail!.subject}". Written there since: ${since || 'nothing'}.`)}\n`
    + 'Write to them only if this task asks for that; otherwise tell the person it is for.', seen: { at } };
}

/** How often a calendar watch re-reads, so a meeting added later is seen, and when an unreadable mailbox is tried again. */
const LOOK_AGAIN_MS = 15 * 60_000;

/** Fire for the next matching meeting due by the next tick; else re-read at its fire time or the next look. */
async function readCalendar(holder: string, w: Extract<Watch, { kind: 'calendar' }>, seen: Seen): Promise<{ fire: string; seen: Seen } | { rearmAt: number; seen: Seen }> {
  const { calendarItems, normalizeTitle } = await import('../tools/unified-read.js');
  const now = Date.now();
  const r = await calendarItems(holder, nameOf(holder), { days: 2 });
  if (r.failures.filter((f) => !f.partial).length >= r.sources.length) {
    const error = r.failures[0] ? `${r.failures[0].label}: ${r.failures[0].error}` : 'no calendar is connected';
    return { rearmAt: now + LOOK_AGAIN_MS, seen: { ...seen, error, at: now } };
  }
  const next = r.items
    .filter((i) => !i.allDay && i.title.toLowerCase().includes(w.title.toLowerCase()) && Date.parse(i.startISO) > now)
    .map((item) => ({ item, key: `${item.startISO}|${normalizeTitle(item.title)}`, ft: Date.parse(item.startISO) - w.minutesBefore * 60_000 }))
    .filter((c) => !seen.fired?.includes(c.key))
    .sort((a, b) => a.ft - b.ft)[0];
  if (next && next.ft <= now + 30_000) {
    return { fire: `The meeting ${fenceExternal('calendar event', 'the calendar', `"${next.item.title}" starts ${next.item.when}.`)}`, seen: { fired: [...(seen.fired ?? []), next.key].slice(-50), at: now } };
  }
  return { rearmAt: Math.min(next?.ft ?? Infinity, now + LOOK_AGAIN_MS), seen: { ...seen, error: undefined, at: now } };
}

/** Read a new page or command watch at once: its baseline, or why it cannot check, said in the turn that set it up. */
export async function firstRead(taskId: string): Promise<string> {
  const failed = (error: string): string => `Watching: the first check failed (${error}); it is checked again on the schedule.`;
  try {
    const r = await checkWatch(scheduleRow(taskId) ?? {});
    const { seen } = r;
    // A first read finds nothing to act on, so a fire is a run asked for meanwhile: it stays asked for.
    noteUnsettled(patchWork(taskId, { watch_seen: JSON.stringify('fire' in r ? { ...seen, pending: r.fire } : seen) }), 'watch: first read', { taskId });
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
  const { waitsForItsCommand } = await import('../agent/tools/cat/fs.js');
  const o = toolResultOf(await executeTool(holder, waitsForItsCommand({ id: uuidv4(), name: 'shell', arguments: { script } })));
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

// What moves by itself on a page: a time of day, and how long ago. A date or a number is news.
const MOVES_BY_ITSELF = /(?<![\d:])\d{1,2}:\d\d(:\d\d(\.\d+)?)?(\s?[AP]M\b|Z\b)?|\b\d+\s?(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)\s+ago\b/gi;

/** The lines removed ("- ") then added ("+ ") between two reads, compared with the time of day masked; '' when none. A line
 *  counts as often as it stands: one of two equal lines gone is a change. */
export function changedLines(before: string, after: string): string {
  const lines = (t: string): string[] => t.split('\n').map((l) => l.trim()).filter(Boolean);
  const [b, a] = [lines(before), lines(after)];
  const without = (from: string[], other: string[], mark: string): string[] => {
    const left = new Map<string, number>();
    for (const l of other) { const k = l.replace(MOVES_BY_ITSELF, '#'); left.set(k, (left.get(k) ?? 0) + 1); }
    return from.filter((l) => {
      const k = l.replace(MOVES_BY_ITSELF, '#');
      const n = left.get(k) ?? 0;
      if (n > 0) left.set(k, n - 1);
      return n === 0;
    }).map((l) => `${mark} ${l}`);
  };
  const changed = [...without(b, a, '-'), ...without(a, b, '+')];
  return changed.length > 40 ? [...changed.slice(0, 40), `... and ${changed.length - 40} more changed lines`].join('\n') : changed.join('\n');
}
