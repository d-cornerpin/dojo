import { useState } from 'react';
import { parseUtc } from '../lib/dates';

/** Convert a Date to "YYYY-MM-DDTHH:MM" in the browser's local timezone (for datetime-local inputs) */
function toLocalIso(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

export interface ScheduleConfig {
  scheduledStart: string | null;
  repeatInterval: number | null;
  repeatUnit: string | null;
  repeatEndType: string;
  repeatEndValue: string | null;
  /** CSV of day-of-week ints (0=Sun..6=Sat) for repeatUnit='specific_days'. */
  repeatDaysOfWeek: string | null;
  /**
   * Full ISO timestamp anchoring every future run of a recurring task; only
   * the time-of-day matters. Null = falls back to scheduledStart.
   */
  anchorTime: string | null;
}

const DAY_PILLS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'Sun' },
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
];

export function parseDaysCSV(s: string | null): Set<number> {
  if (!s) return new Set();
  const out = new Set<number>();
  for (const part of s.split(',')) {
    const n = parseInt(part.trim(), 10);
    if (Number.isInteger(n) && n >= 0 && n <= 6) out.add(n);
  }
  return out;
}

interface TaskScheduleFormProps {
  value: ScheduleConfig;
  onChange: (config: ScheduleConfig) => void;
}

export const DEFAULT_SCHEDULE: ScheduleConfig = {
  scheduledStart: null,
  repeatInterval: null,
  repeatUnit: null,
  repeatEndType: 'never',
  repeatEndValue: null,
  repeatDaysOfWeek: null,
  anchorTime: null,
};

/** The calendar date `days` from now on THIS computer's clock, as YYYY-MM-DD (not UTC). */
export function localDateDaysFromNow(days: number, now: Date = new Date()): string {
  const d = new Date(Number(now));
  d.setDate(d.getDate() + days);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Helpers for the "Runs at" picker: the anchor is a full ISO timestamp but
// the UI shows HH:MM, so edits keep the date portion and mutate only H:M.
function anchorTimeOfDay(iso: string | null): string {
  if (!iso) return '';
  const d = parseUtc(iso);
  if (!d || isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function applyTimeOfDayToAnchor(currentAnchorIso: string | null, fallbackIso: string | null, hhmm: string): string | null {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map((p) => parseInt(p, 10));
  if (isNaN(h) || isNaN(m)) return null;
  const base = parseUtc(currentAnchorIso) ?? parseUtc(fallbackIso) ?? new Date();
  if (isNaN(base.getTime())) return null;
  base.setHours(h, m, 0, 0);
  return base.toISOString();
}

export const TaskScheduleForm = ({ value, onChange }: TaskScheduleFormProps) => {
  const [enabled, setEnabled] = useState(!!value.scheduledStart);
  // A recurring schedule is identified by repeatUnit: the unit drives the
  // engine, and interval is ignored for specific_days.
  const [repeatEnabled, setRepeatEnabled] = useState(!!value.repeatUnit || !!value.repeatInterval);

  const update = (partial: Partial<ScheduleConfig>) => {
    onChange({ ...value, ...partial });
  };

  const handleToggle = (on: boolean) => {
    setEnabled(on);
    if (!on) {
      onChange(DEFAULT_SCHEDULE);
    } else {
      // Default to 1 hour from now in LOCAL time (for the datetime-local input)
      const future = new Date(Date.now() + 3600000);
      update({ scheduledStart: future.toISOString() });
      // We store UTC but display local; the dateTimeValue getter converts.
    }
  };

  // Server UTC -> the local "YYYY-MM-DDTHH:MM" a datetime-local input wants.
  const dateTimeValue = (() => {
    if (!value.scheduledStart) return '';
    // parseUtc is the one parser handling both the Z and the Z-less ISO forms.
    const d = parseUtc(value.scheduledStart);
    if (!d || isNaN(d.getTime())) return '';
    return toLocalIso(d);
  })();

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-sm text-ui/70">Schedule this task</span>
        <button
          onClick={() => handleToggle(!enabled)}
          className={`toggle-switch ${enabled ? 'toggle-on' : ''}`}
        >
          <span className="toggle-knob" />
        </button>
      </div>

      {enabled && (
        <div className="space-y-3 pl-2 border-l-2 border-ui/[0.06]">
          <div>
            <label className="text-xs text-ui/40 block mb-1">Start Date & Time</label>
            <input
              type="datetime-local"
              value={dateTimeValue}
              onChange={(e) => {
                const start = e.target.value ? new Date(e.target.value).toISOString() : null;
                // "Runs at" follows the start unless it was set to a different time of day.
                const follows = !!value.anchorTime && anchorTimeOfDay(value.anchorTime) === anchorTimeOfDay(value.scheduledStart);
                update(follows ? { scheduledStart: start, anchorTime: start } : { scheduledStart: start });
              }}
              className="glass-input text-sm"
            />
          </div>

          <div className="flex items-center justify-between">
            <span className="text-xs text-ui/55">Repeat</span>
            <button
              onClick={() => {
                setRepeatEnabled(!repeatEnabled);
                if (repeatEnabled) {
                  update({ repeatInterval: null, repeatUnit: null, repeatEndType: 'never', repeatEndValue: null, anchorTime: null });
                } else {
                  // Seed the anchor from scheduledStart so every future run
                  // keeps the chosen time-of-day (no completion-drift).
                  update({
                    repeatInterval: 1,
                    repeatUnit: 'days',
                    anchorTime: value.anchorTime ?? value.scheduledStart ?? null,
                  });
                }
              }}
              className={`toggle-switch ${repeatEnabled ? 'toggle-on' : ''}`}
            >
              <span className="toggle-knob" />
            </button>
          </div>

          {repeatEnabled && (
            <div className="space-y-2">
              {/* Runs at: the anchor's time-of-day. Edit it to change WHEN the
                  recurring task fires without recreating it. */}
              <div>
                <label className="text-xs text-ui/40 block mb-1">
                  Runs at
                  <span className="ml-2 text-ui/30 font-normal">, wall-clock anchor; ignores how long each run takes</span>
                </label>
                <input
                  type="time"
                  value={anchorTimeOfDay(value.anchorTime ?? value.scheduledStart)}
                  onChange={(e) => update({
                    anchorTime: applyTimeOfDayToAnchor(value.anchorTime, value.scheduledStart, e.target.value),
                  })}
                  className="glass-input text-sm"
                />
              </div>
              <div className="flex items-center gap-2">
                {value.repeatUnit !== 'specific_days' && (
                  <>
                    <span className="text-xs text-ui/40">Every</span>
                    <input
                      type="number"
                      min={1}
                      value={value.repeatInterval ?? 1}
                      onChange={(e) => update({ repeatInterval: Number(e.target.value) })}
                      className="glass-input w-16 text-sm text-center py-1"
                    />
                  </>
                )}
                <select
                  value={value.repeatUnit ?? 'days'}
                  onChange={(e) => {
                    const nextUnit = e.target.value;
                    if (nextUnit === 'specific_days') {
                      // Switching to specific_days: interval is fixed at 1, clear it from UI
                      update({ repeatUnit: nextUnit, repeatInterval: 1, repeatDaysOfWeek: value.repeatDaysOfWeek ?? '' });
                    } else {
                      update({ repeatUnit: nextUnit, repeatDaysOfWeek: null });
                    }
                  }}
                  className="glass-select text-sm py-1"
                >
                  <option value="minutes">Minutes</option>
                  <option value="hours">Hours</option>
                  <option value="days">Days</option>
                  <option value="weekdays">Weekdays (Mon–Fri)</option>
                  <option value="weeks">Weeks</option>
                  <option value="months">Months</option>
                  <option value="years">Years</option>
                  <option value="specific_days">Specific days of week…</option>
                </select>
              </div>

              {value.repeatUnit === 'specific_days' && (
                <div>
                  <label className="text-xs text-ui/40 block mb-1">Days</label>
                  <div className="flex flex-wrap gap-1.5">
                    {DAY_PILLS.map((pill) => {
                      const selected = parseDaysCSV(value.repeatDaysOfWeek);
                      const isOn = selected.has(pill.value);
                      return (
                        <button
                          key={pill.value}
                          type="button"
                          onClick={() => {
                            const next = new Set(selected);
                            if (isOn) next.delete(pill.value);
                            else next.add(pill.value);
                            const csv = [...next].sort((a, b) => a - b).join(',');
                            update({ repeatDaysOfWeek: csv.length > 0 ? csv : '' });
                          }}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                            isOn
                              ? 'bg-cp-teal/20 text-cp-teal border border-cp-teal/40'
                              : 'bg-ui/[0.05] text-ui/55 border border-ui/[0.10] hover:bg-ui/[0.08]'
                          }`}
                        >
                          {pill.label}
                        </button>
                      );
                    })}
                  </div>
                  {!value.repeatDaysOfWeek && (
                    <p className="text-[11px] text-cp-coral/70 mt-1">Select at least one day.</p>
                  )}
                </div>
              )}

              <div>
                <label className="text-xs text-ui/40 block mb-1">End</label>
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" checked={value.repeatEndType === 'never'} onChange={() => update({ repeatEndType: 'never', repeatEndValue: null })}
                      className="text-cp-teal bg-ui/[0.05] border-ui/[0.15]" />
                    <span className="text-xs text-ui/55">Never</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" checked={value.repeatEndType === 'after_count'} onChange={() => update({ repeatEndType: 'after_count', repeatEndValue: '10' })}
                      className="text-cp-teal bg-ui/[0.05] border-ui/[0.15]" />
                    <span className="text-xs text-ui/55">After</span>
                    {value.repeatEndType === 'after_count' && (
                      <input type="number" min={1} value={value.repeatEndValue ?? '10'}
                        onChange={(e) => update({ repeatEndValue: e.target.value })}
                        className="glass-input w-16 text-xs py-0.5 text-center" />
                    )}
                    <span className="text-xs text-ui/40">runs</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" checked={value.repeatEndType === 'on_date'} onChange={() => update({ repeatEndType: 'on_date', repeatEndValue: localDateDaysFromNow(30) })}
                      className="text-cp-teal bg-ui/[0.05] border-ui/[0.15]" />
                    <span className="text-xs text-ui/55">On</span>
                    {value.repeatEndType === 'on_date' && (
                      <input type="date" value={value.repeatEndValue ?? ''}
                        onChange={(e) => update({ repeatEndValue: e.target.value })}
                        className="glass-input text-xs py-0.5" />
                    )}
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
