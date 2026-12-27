import { useEffect, useState } from 'react';
import * as api from '../lib/api';
import { formatDate, parseUtc } from '../lib/dates';
import { Choice, Field, Select, Switch } from './ui';

/** The form's choices as the task routes take them: what is saved and what is previewed. */
export function scheduleBody(s: ScheduleConfig) {
  return {
    scheduled_start: s.scheduledStart,
    repeat_interval: s.repeatInterval,
    repeat_unit: s.repeatUnit,
    repeat_end_type: s.repeatEndType,
    repeat_end_value: s.repeatEndValue,
    repeat_days_of_week: s.repeatDaysOfWeek,
    anchor_time: s.anchorTime ?? s.scheduledStart,
  };
}

/** The next three dates of a repeat that is not saved yet, or why it cannot run. */
function NextRuns({ value, taskId }: { value: ScheduleConfig; taskId?: string }) {
  const [said, setSaid] = useState<Awaited<ReturnType<typeof api.previewSchedule>> | null>(null);
  const asked = value.scheduledStart && value.repeatUnit ? JSON.stringify({ ...scheduleBody(value), taskId }) : null;
  useEffect(() => {
    let late = false;
    setSaid(null);
    if (asked) api.previewSchedule(JSON.parse(asked)).then((res) => { if (!late) setSaid(res); });
    return () => { late = true; };
  }, [asked]);

  if (!said) return null;
  if (!said.ok) return <p className="t-desc">{said.error}</p>;
  const { runs } = said.data;
  return runs && (
    <div>
      <span className="t-field block mb-1.5">Next runs</span>
      {runs.length === 0
        ? <p className="t-desc">No run left.</p>
        : runs.map((at) => <p key={at} className="t-desc text-ink-2">{formatDate(at, 'short')}</p>)}
    </div>
  );
}

/** Convert a Date to "YYYY-MM-DDTHH:MM" in the browser's local timezone (for datetime-local inputs) */
function toLocalIso(d: Date): string {
  const year = String(d.getFullYear()).padStart(4, '0');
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
  /** The stored task being edited, so its past runs count. */
  taskId?: string;
  /** False when the schedule shown is the saved one, or the refusal of its Save already stands. */
  preview?: boolean;
  /** Told whether scheduling is switched on, which the value alone does not say. */
  onEnabled?: (on: boolean) => void;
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

export const TaskScheduleForm = ({ value, onChange, taskId, preview = true, onEnabled }: TaskScheduleFormProps) => {
  const [enabled, setEnabled] = useState(!!value.scheduledStart);
  useEffect(() => { onEnabled?.(enabled); }, [enabled, onEnabled]);
  // A recurring schedule is identified by repeatUnit: the unit drives the
  // engine, and interval is ignored for specific_days.
  const repeatEnabled = !!value.repeatUnit || !!value.repeatInterval;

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
        <span className="t-field">Schedule this task</span>
        <Switch label="Schedule this task" on={enabled} onChange={() => handleToggle(!enabled)} />
      </div>

      {enabled && (
        <div className="space-y-3">
          <Field label="Starts">
            <input
              type="datetime-local"
              value={dateTimeValue}
              onChange={(e) => {
                const start = e.target.value ? new Date(e.target.value).toISOString() : null;
                // "Runs at" follows the start unless it was set to a different time of day.
                const follows = !!value.anchorTime && anchorTimeOfDay(value.anchorTime) === anchorTimeOfDay(value.scheduledStart);
                update(follows ? { scheduledStart: start, anchorTime: start } : { scheduledStart: start });
              }}
              aria-label="Start date and time"
            />
          </Field>

          <div className="flex items-center justify-between">
            <span className="t-field">Repeat</span>
            <Switch label="Repeat" on={repeatEnabled} onChange={() => {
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
              }} />
          </div>

          {repeatEnabled && (
            <div className="space-y-2">
              {/* Runs at: the anchor's time of day. */}
              <Field label="Runs at">
                <input
                  type="time"
                  value={anchorTimeOfDay(value.anchorTime ?? value.scheduledStart)}
                  onChange={(e) => update({
                    anchorTime: applyTimeOfDayToAnchor(value.anchorTime, value.scheduledStart, e.target.value),
                  })}
                  aria-label="Runs at"
                />
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                {value.repeatUnit !== 'specific_days' && (
                  <>
                    <span className="t-desc text-ink-2">Every</span>
                    <input
                      type="number"
                      min={1}
                      value={value.repeatInterval ?? 1}
                      onChange={(e) => update({ repeatInterval: Number(e.target.value) })}
                      aria-label="Repeat every"
                    />
                  </>
                )}
                <Select value={value.repeatUnit ?? 'days'} onChange={(e) => {
                    const nextUnit = e.target.value;
                    if (nextUnit === 'specific_days') {
                      // Switching to specific_days: interval is fixed at 1, clear it from UI
                      update({ repeatUnit: nextUnit, repeatInterval: 1, repeatDaysOfWeek: value.repeatDaysOfWeek ?? '' });
                    } else {
                      update({ repeatUnit: nextUnit, repeatDaysOfWeek: null });
                    }
                  }} aria-label="Repeat unit" className="!w-auto">
                  <option value="minutes">Minutes</option>
                  <option value="hours">Hours</option>
                  <option value="days">Days</option>
                  <option value="weekdays">Weekdays (Mon to Fri)</option>
                  <option value="weeks">Weeks</option>
                  <option value="months">Months</option>
                  <option value="years">Years</option>
                  <option value="specific_days">Chosen days...</option>
                </Select>
              </div>

              {value.repeatUnit === 'specific_days' && (
                <div>
                  <span className="t-field block mb-1.5">Days</span>
                  <Choice line label="Days" value={[...parseDaysCSV(value.repeatDaysOfWeek)].map(String)} options={DAY_PILLS.map((d) => ({ v: String(d.value), l: d.label }))}
                    onChange={(day) => {
                      const next = parseDaysCSV(value.repeatDaysOfWeek);
                      if (!next.delete(Number(day))) next.add(Number(day));
                      update({ repeatDaysOfWeek: [...next].sort((a, b) => a - b).join(',') });
                    }} />
                </div>
              )}

              <div>
                <span className="t-field block mb-1.5">Ends</span>
                <div className="flex flex-wrap items-center gap-2">
                  <Choice label="Ends" value={value.repeatEndType} options={[{ v: 'never', l: 'Never' }, { v: 'after_count', l: 'After' }, { v: 'on_date', l: 'On a date' }]}
                    onChange={(end) => update({ repeatEndType: end, repeatEndValue: end === 'after_count' ? '10' : end === 'on_date' ? localDateDaysFromNow(30) : null })} />
                  {value.repeatEndType === 'after_count' && (
                    <>
                      <input type="number" min={1} value={value.repeatEndValue ?? '10'} onChange={(e) => update({ repeatEndValue: e.target.value })} aria-label="Number of runs" />
                      <span className="t-desc">runs</span>
                    </>
                  )}
                  {value.repeatEndType === 'on_date' && (
                    <input type="date" value={value.repeatEndValue ?? ''} onChange={(e) => update({ repeatEndValue: e.target.value })} aria-label="End date" className="!w-auto" />
                  )}
                </div>
              </div>
              {preview && <NextRuns value={value} taskId={taskId} />}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
