// The one reading of a time the model gave. With Z or an offset it is that instant; with none it is a clock time in
// `tz`, else on the Mac's clock, and a date alone is the start of that day. A date or time that does not exist is refused.
import { wallToInstant, instantToWall, getBoxTimeZone, type WallClock } from '../scheduler/engine.js';

const ZONED_RE = /(?:Z|[+-]\d\d:?\d\d)$/i;
const WALL_CLOCK_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/;

export function readModelTime(text: string, tz?: unknown): { ok: true; ms: number } | { ok: false; why: string } {
  const t = text.trim();
  const unread = { ok: false as const, why: `The time "${text}" cannot be read as a date` };
  const unreal = { ok: false as const, why: `"${text}" is not a real date or clock time (check the month, day and hour)` };
  if (ZONED_RE.test(t)) {
    const ms = Date.parse(t);
    if (Number.isNaN(ms)) return unread;
    // Date.parse slides Feb 30 into March.
    const d = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
    return d && new Date(Date.UTC(+d[1], +d[2] - 1, +d[3])).getUTCDate() !== +d[3] ? unreal : { ok: true, ms };
  }
  const m = WALL_CLOCK_RE.exec(t);
  if (!m) return unread;
  const zone = typeof tz === 'string' && tz.trim() ? tz.trim() : getBoxTimeZone();
  const wall: WallClock = { year: +m[1], month: +m[2], day: +m[3], hour: +(m[4] ?? 0), minute: +(m[5] ?? 0), second: +(m[6] ?? 0) };
  let ms: number;
  try { ms = wallToInstant(wall, zone).getTime(); } catch { return { ok: false, why: `The time zone "${zone}" is not one the engine knows` }; }
  // The pattern checks shape, not sense: Feb 30 or hour 25 would slide into a day nobody asked for.
  const back = Number.isNaN(ms) ? null : instantToWall(ms, zone);
  if (!back || wall.hour > 23 || wall.minute > 59 || wall.second > 59 || back.year !== wall.year || back.month !== wall.month || back.day !== wall.day) {
    return unreal;
  }
  return { ok: true, ms };
}
