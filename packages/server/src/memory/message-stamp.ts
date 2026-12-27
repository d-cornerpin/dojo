// One formatter for every block that says WHEN. It renders the recorded instant, never "3 hours ago", so the bytes
// do not change with the clock (cache prefix). Its own module: importing it from the assembler closes a cycle.

import { MOOD_MARKER_SOURCE } from '@dojo/shared';

/** `messages.created_at` is epoch-ms INTEGER while `deliveries.created_at` is TEXT; both convert here, once. */
export function normalizeCreatedAtUtc(createdAt: string | number): string | null {
  if (typeof createdAt === 'number') {
    return Number.isFinite(createdAt) && createdAt >= 1600000000000
      ? new Date(createdAt).toISOString() : null;
  }
  let s = createdAt.trim();
  if (!s.includes('T')) s = s.replace(' ', 'T');
  if (!/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) s += 'Z';
  return s;
}

/** Same en-US 12-hour format as `renderCurrentTimeMessage` so the model compares like with like; the offset is
 *  the one in force at that instant, so a stamp never moves once written. Null when unparseable. */
export function renderMessageTimeStamp(createdAt: string | number | null | undefined): string | null {
  const instant = renderInstant(createdAt);
  return instant === null ? null : `[${instant}]`;
}

/** A stamp or row label the model echoed at the start of its reply: the shape `renderMessageTimeStamp` writes
 *  (month-name with an optional UTC offset, then ` · <subject>`, or ISO date and time), a leading run of them. A bracket
 *  with no clock time is real content. */
const STAMP_SOURCE =
  String.raw`\[(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s\d{1,2},\s\d{4},\s\d{1,2}:\d{2}[\s\u202F\u00A0]?(?:AM|PM)(?: UTC(?:[+-]\d{2}:\d{2}(?: · [^\]]*)?)?)?|\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}(?::\d{2})?[\s\u202F\u00A0]?(?:AM|PM|UTC|Z)?)\]\s*`;
// A leading mood marker is kept: the stamp behind it is what goes.
const LEADING_TIME_STAMP_RE = new RegExp(String.raw`^\s*((?:${MOOD_MARKER_SOURCE}\s*)?)` + STAMP_SOURCE, 'i');

export function stripLeadingTimeStamp(text: string): string {
  let out = text;
  while (LEADING_TIME_STAMP_RE.test(out)) out = out.replace(LEADING_TIME_STAMP_RE, '$1');
  return out;
}

/** True when text is nothing but echoed stamps or row labels: an echo says nothing, so it is no note and no reply. */
export function isRowLabelOnly(text: string | null | undefined): boolean {
  return typeof text === 'string' && text.trim() !== '' && stripLeadingTimeStamp(text).trim() === '';
}

export function renderInstant(createdAt: string | number | null | undefined): string | null {
  if (!createdAt) return null;
  const iso = normalizeCreatedAtUtc(createdAt);
  if (iso === null) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const f = formatters();
  return `${f.local.format(d)} ${utcOffset(d, f.offset)}`;
}

/** The local day of a recorded instant, `YYYY-MM-DD`: the one form in which a memory or a briefing carries its day.
 *  Null when unparseable, as `renderInstant`. */
export function renderLocalDay(createdAt: string | number): string | null {
  const d = new Date(normalizeCreatedAtUtc(createdAt) ?? Number.NaN);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-CA');
}

/** How a person reads a time: the local clock with no offset ("1:57 PM"), the month and day only when the day is
 *  not today's, the year too only when it differs from now's. Null when unparseable, as `renderInstant`. */
export function renderClockTime(createdAt: string | number | null | undefined, now: number = Date.now()): string | null {
  if (!createdAt) return null;
  const iso = normalizeCreatedAtUtc(createdAt);
  if (iso === null) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const f = formatters();
  const time = f.clock.format(d);
  const part = (at: Date, type: string): string => f.local.formatToParts(at).find((p) => p.type === type)?.value ?? '';
  const same = (type: string): boolean => part(d, type) === part(new Date(now), type);
  if (same('year') && same('month') && same('day')) return time;
  return `${part(d, 'month')} ${part(d, 'day')}${same('year') ? '' : `, ${part(d, 'year')}`}, ${time}`;
}

/** Building an Intl formatter costs about a hundred times a format call, and a turn renders hundreds of stamps:
 *  one set per process timezone, rebuilt only when TZ changes. */
let cached: { tz: string | undefined; local: Intl.DateTimeFormat; offset: Intl.DateTimeFormat; clock: Intl.DateTimeFormat } | null = null;
function formatters(): { local: Intl.DateTimeFormat; offset: Intl.DateTimeFormat; clock: Intl.DateTimeFormat } {
  if (cached === null || cached.tz !== process.env.TZ) {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    cached = {
      tz: process.env.TZ,
      local: new Intl.DateTimeFormat('en-US', {
        timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
      }),
      offset: new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }),
      clock: new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true }),
    };
  }
  return cached;
}

/** `UTC±HH:MM` at `d` (`longOffset` prints `GMT-07:00`, or bare `GMT` at zero). */
function utcOffset(d: Date, offset: Intl.DateTimeFormat): string {
  const name = offset.formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /GMT([+-])(\d{1,2}):?(\d{2})?/.exec(name);
  return m ? `UTC${m[1]}${m[2].padStart(2, '0')}:${m[3] ?? '00'}` : 'UTC+00:00';
}

/** A fixed fallback string, so the degraded path is byte-stable too. */
export function recordedInstant(createdAt: string | number | null | undefined): string {
  return renderMessageTimeStamp(createdAt) ?? '[time not recorded]';
}
