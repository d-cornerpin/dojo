import { describe, it, expect } from 'vitest';
import { STARTER_ROUTINES, starterSchedule, starterSentence, StarterRoutine } from '../components/StarterRoutines';

const byLabel = (label: string): StarterRoutine => {
  const found = STARTER_ROUTINES.find((r) => r.label === label);
  if (!found) throw new Error(`no starter named ${label}`);
  return found;
};

describe('a starter routine starts at its next time', () => {
  it('starts the morning brief at 07:30 on the next weekday', () => {
    const s = byLabel('Morning brief');
    // Wednesday 06:00 local: that same day at 07:30.
    const early = new Date(starterSchedule(s, new Date(2026, 11, 9, 6, 0)).scheduledStart!);
    expect([early.getFullYear(), early.getMonth(), early.getDate(), early.getHours(), early.getMinutes(), early.getDay()])
      .toEqual([2026, 11, 9, 7, 30, 3]);
    // Wednesday 08:00 local: the time has passed, so Thursday 07:30.
    const late = new Date(starterSchedule(s, new Date(2026, 11, 9, 8, 0)).scheduledStart!);
    expect([late.getFullYear(), late.getMonth(), late.getDate(), late.getHours(), late.getMinutes(), late.getDay()])
      .toEqual([2026, 11, 10, 7, 30, 4]);
    // Friday 08:00 local: the weekend is skipped, so the next Monday 07:30.
    const friday = new Date(starterSchedule(s, new Date(2026, 11, 11, 8, 0)).scheduledStart!);
    expect([friday.getFullYear(), friday.getMonth(), friday.getDate(), friday.getHours(), friday.getMinutes(), friday.getDay()])
      .toEqual([2026, 11, 14, 7, 30, 1]);
  });

  it('starts the weekly review at 16:00 on the next listed day', () => {
    const s = byLabel('Weekly review');
    // Friday 15:00 local: that same Friday at 16:00.
    const sameDay = new Date(starterSchedule(s, new Date(2026, 11, 11, 15, 0)).scheduledStart!);
    expect([sameDay.getFullYear(), sameDay.getMonth(), sameDay.getDate(), sameDay.getHours(), sameDay.getMinutes(), sameDay.getDay()])
      .toEqual([2026, 11, 11, 16, 0, 5]);
    // Friday 17:00 local: the time has passed, so the next Friday.
    const nextWeek = new Date(starterSchedule(s, new Date(2026, 11, 11, 17, 0)).scheduledStart!);
    expect([nextWeek.getFullYear(), nextWeek.getMonth(), nextWeek.getDate(), nextWeek.getHours(), nextWeek.getMinutes(), nextWeek.getDay()])
      .toEqual([2026, 11, 18, 16, 0, 5]);
  });

  it('starts the bill heads-up on the 25th, this month if still ahead', () => {
    const s = byLabel('Bill heads-up');
    const onThe10th = new Date(starterSchedule(s, new Date(2026, 11, 10, 12, 0)).scheduledStart!);
    expect([onThe10th.getFullYear(), onThe10th.getMonth(), onThe10th.getDate(), onThe10th.getHours(), onThe10th.getMinutes()])
      .toEqual([2026, 11, 25, 9, 0]);
    // The 25th at 10:00 local: the time has passed, so the 25th of next month.
    const onThe25th = new Date(starterSchedule(s, new Date(2026, 11, 25, 10, 0)).scheduledStart!);
    expect([onThe25th.getFullYear(), onThe25th.getMonth(), onThe25th.getDate(), onThe25th.getHours(), onThe25th.getMinutes()])
      .toEqual([2027, 0, 25, 9, 0]);
  });

  it('anchors every schedule at its own start, repeating forever', () => {
    for (const s of STARTER_ROUTINES) {
      const cfg = starterSchedule(s);
      expect(cfg.anchorTime).toBe(cfg.scheduledStart);
      expect(cfg.repeatUnit).toBe(s.schedule?.repeatUnit ?? null);
      expect(cfg.repeatEndType).toBe('never');
    }
  });

  it('starts a specific-days starter with no listed day at the next occurrence of its time', () => {
    const s: StarterRoutine = { label: 'x', title: 'x', description: 'x', schedule: { repeatUnit: 'specific_days', repeatDaysOfWeek: '', time: '09:00' } };
    const start = new Date(starterSchedule(s, new Date(2026, 11, 9, 6, 0)).scheduledStart!);
    expect([start.getDate(), start.getHours(), start.getMinutes()]).toEqual([9, 9, 0]);
  });

  it('says the plain words after the description, and only when there are words', () => {
    expect(starterSentence(byLabel('Morning brief')))
      .toBe('Write my morning brief and send it to me. Set it up as a scheduled job that runs every weekday at 7:30 am.');
    const noWhen: StarterRoutine = { label: 'x', title: 'x', description: 'Just this.' };
    expect(starterSentence(noWhen)).toBe('Just this.');
  });
});
