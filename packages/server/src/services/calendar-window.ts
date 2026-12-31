// Calendar window helpers: UTC windows for "today / this Wednesday / the next 7 days" in a local timezone, so a
// day-scoped query keeps late-evening events that crossed midnight in UTC (calendar_agenda, calendar_search).
// And the reading of every calendar of one account, as both providers' agenda and search do it, and what is printed.

import { outsideSpan } from '../tools/external-content.js';
import { formatTimeRangeForAgent } from './format-time.js';

const DEFAULT_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Minutes that `timezone`'s wall clock is offset from UTC at `date` (positive east of UTC). */
function getTimezoneOffsetMinutes(date: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: string): number => {
    const v = parts.find(p => p.type === type)?.value ?? '0';
    return parseInt(v, 10);
  };

  // hour can be '24' for midnight in some en-US locale builds; normalize
  let hour = get('hour');
  if (hour === 24) hour = 0;

  const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), hour, get('minute'), get('second'));
  return Math.round((asUTC - date.getTime()) / 60000);
}

/** Local-clock datetime in `timezone` as a UTC Date; two passes so a DST jump cannot skew the offset. */
function localToUTC(
  dateStr: string,
  hour: number,
  minute: number,
  second: number,
  timezone: string,
): Date {
  const isoLocal = `${dateStr}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}Z`;
  let candidate = new Date(isoLocal);
  for (let i = 0; i < 2; i++) {
    const offsetMin = getTimezoneOffsetMinutes(candidate, timezone);
    candidate = new Date(Date.parse(isoLocal) - offsetMin * 60000);
  }
  return candidate;
}

function todayInTimezone(timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** UTC instant of local midnight `days` days after `dateStr` (y-m-d arithmetic, so DST days stay exact). */
function addDaysLocalMidnight(dateStr: string, days: number, timezone: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  const endDateStr = new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
  return localToUTC(endDateStr, 0, 0, 0, timezone);
}

export interface CalendarWindowInput {
  /** Days to span (1 = single day, 7 = week). Default 1. */
  days?: number;
  timezone?: string;
  /** Anchor date (YYYY-MM-DD in `timezone`); else local today if `timezone` is set, else "now" (UTC). */
  start_date?: string;
}

export interface CalendarWindow {
  /** ISO 8601 UTC instant for the window start. */
  startISO: string;
  /** ISO 8601 UTC instant for the window end (exclusive). */
  endISO: string;
  timezone: string;
  anchored: boolean;
}

/** Compute a calendar query time window; see CalendarWindowInput for the semantics. */
export function computeCalendarWindow(input: CalendarWindowInput): CalendarWindow {
  const days = Math.max(1, Math.floor(input.days ?? 1));
  const timezone = input.timezone ?? DEFAULT_TIMEZONE;

  if (input.start_date) {
    const start = localToUTC(input.start_date, 0, 0, 0, timezone);
    const end = addDaysLocalMidnight(input.start_date, days, timezone);
    return { startISO: start.toISOString(), endISO: end.toISOString(), timezone, anchored: true };
  }

  if (input.timezone) {
    const today = todayInTimezone(timezone);
    const start = localToUTC(today, 0, 0, 0, timezone);
    const end = addDaysLocalMidnight(today, days, timezone);
    return { startISO: start.toISOString(), endISO: end.toISOString(), timezone, anchored: true };
  }

  // No timezone and no start_date: the window runs from now to now+days.
  const now = new Date();
  const end = new Date(now.getTime() + days * 86400000);
  return { startISO: now.toISOString(), endISO: end.toISOString(), timezone, anchored: false };
}

/** Every calendar's events in one list in time order, with the names of the calendars asked. A calendar that cannot
 *  be read is named in `unread`; the read fails only when none could be read. */
export async function readEachCalendar<T extends { start: Date | null }>(
  calendars: Array<{ name: string; read: () => Promise<{ ok: true; items: T[] } | { ok: false; error: string }> }>,
): Promise<{ ok: true; items: T[]; calendars: string[]; unread: Array<{ name: string; error: string }> } | { ok: false; error: string }> {
  const items: T[] = [];
  const unread: Array<{ name: string; error: string }> = [];
  // One at a time: Microsoft refuses more than a few reads of one mailbox at once.
  for (const { name, read } of calendars) {
    const result = await read();
    if (result.ok) items.push(...result.items);
    else unread.push({ name, error: result.error });
  }
  if (unread.length > 0 && unread.length === calendars.length) return { ok: false, error: unread[0].error };
  items.sort((a, b) => (a.start?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.start?.getTime() ?? Number.MAX_SAFE_INTEGER));
  return { ok: true, items, calendars: calendars.map((c) => c.name), unread };
}

/** What an agenda line says so the event can be changed: its id, and its calendar when that is not the main one. */
export function eventRef(e: { id: string; calendarId?: string }): string {
  return `ID: ${e.id}${e.calendarId ? `, calendar_id: ${e.calendarId}` : ''}`;
}

/** One account's events and unread calendars as an agenda or a search prints them. */
export function eventReport(
  fetched: {
    items: Array<{ title: string; start: Date | null; end: Date | null; rawStart: string; rawEnd: string; allDay: boolean; location?: string; notes?: string; id: string; calendarId?: string }>;
    unread: Array<{ name: string; error: string }>;
  },
  timezone: string | undefined,
): { events: string; unread: string } {
  const events = fetched.items.map(e => {
    const when = e.start && e.end
      ? formatTimeRangeForAgent(e.start, e.end, { timezone, allDay: e.allDay })
      : `${e.rawStart} to ${e.rawEnd} (could not parse)`;
    let line = `- ${e.title}\n  ${when}`;
    if (e.location) line += `\n  Location: ${e.location}`;
    if (e.notes) line += `\n  Notes: ${e.notes.slice(0, 200)}`;
    return outsideSpan(`${line}\n  ${eventRef(e)}`);
  });
  return {
    events: events.join('\n\n'),
    unread: (fetched.unread.length > 0 ? '\ncould not read every calendar:' : '')
      + fetched.unread.map(u => `\n${outsideSpan(`could not read calendar "${u.name}": ${u.error}`)}`).join(''),
  };
}
