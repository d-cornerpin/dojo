/** SQLite's datetime('now') has no timezone suffix and new Date() reads that as LOCAL time,
 *  so append 'Z' when the string carries no zone of its own and parse the instant as UTC. */
export function parseUtc(dateStr: string | null | undefined): Date | null {
  if (!dateStr) return null;
  if (dateStr.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(dateStr)) {
    return new Date(dateStr);
  }
  return new Date(dateStr + 'Z');
}

export const clockTime = (d: Date): string => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** When something happened, to the minute: "9:30 AM" today, "Aug 10, 7:00 PM" on another day (with `weekday` "Mon, Aug 10,
 *  7:00 PM"), with the year when it is another one; '' for nothing or an unparseable value. */
export function formatDate(dateStr: string | null | undefined, weekday?: 'short'): string {
  const d = parseUtc(dateStr);
  if (!d || isNaN(d.getTime())) return '';
  const time = clockTime(d);
  return d.toDateString() === new Date().toDateString() ? time : `${shortDay(d, undefined, weekday)}, ${time}`;
}

/** The whole of it, for a hint. */
export const fullDate = (dateStr: string | null | undefined): string => formatDate(dateStr) && parseUtc(dateStr)!.toLocaleString();

/** Date only, no time. */
export function formatDateShort(dateStr: string | null | undefined): string {
  const d = parseUtc(dateStr);
  if (!d || isNaN(d.getTime())) return '';
  return shortDay(d);
}

/** Keep short dates unambiguous across New Year. */
export function shortDay(d: Date, locale?: string, weekday?: 'short' | 'long') {
  return d.toLocaleDateString(locale, {
    weekday, month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
}

/** The day over a part of a list: "Today", "Yesterday", "Wednesday, Dec 23". */
export function dayName(d: Date): string {
  const day = new Date();
  if (d.toDateString() === day.toDateString()) return 'Today';
  day.setDate(day.getDate() - 1);
  return d.toDateString() === day.toDateString() ? 'Yesterday' : shortDay(d, undefined, 'long');
}

/** When something is due, as short as it can be said: "7:00 PM" today, "Tomorrow 7:00 PM", "Sat 7:00 PM", "Aug 10". */
export function formatWhen(dateStr: string | null | undefined): string {
  const d = parseUtc(dateStr);
  if (!d || isNaN(d.getTime())) return '';
  const midnight = (t: Date): number => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const now = new Date();
  const days = Math.round((midnight(d) - midnight(now)) / 86400000);
  if (days < 0 || days > 6) return shortDay(d, 'en-US');
  if (d.getFullYear() !== now.getFullYear()) return formatDate(dateStr);
  const day = days === 0 ? '' : days === 1 ? 'Tomorrow ' : d.toLocaleDateString('en-US', { weekday: 'short' }) + ' ';
  return `${day}${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

/** How long ago, as a card says it: "45s", "3m", "2h", "5d". */
export function formatTimeSince(dateStr: string | null | undefined): string {
  const d = parseUtc(dateStr);
  if (!d || isNaN(d.getTime())) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

/** Coarse "when did this last happen" for the Health page's status rows:
 *  a row's honest answer to a value it cannot read is the same as its answer to no value at all. */
export function formatTimestamp(dateStr: string | null | undefined): string {
  const d = parseUtc(dateStr);
  if (!d || isNaN(d.getTime())) return 'Never';
  const diffMins = Math.floor((Date.now() - d.getTime()) / 60000);
  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  return shortDay(d);
}

/** Relative time ("3m ago", "2h ago", "5d ago"), then a plain date past 30 days. */
export function formatRelative(dateStr: string | null | undefined): string {
  const d = parseUtc(dateStr);
  if (!d || isNaN(d.getTime())) return '';
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return shortDay(d);
}

/** Local calendar day "YYYY-MM-DD"; toISOString() gives the UTC date, wrong late evenings behind UTC. */
export function localDateStamp(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
