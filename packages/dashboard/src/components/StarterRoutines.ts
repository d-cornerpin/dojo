import { DEFAULT_SCHEDULE, parseDaysCSV, ScheduleConfig } from './TaskScheduleForm';

export interface StarterRoutine {
  label: string;
  title: string;
  description: string;
  /** `time` is the local time of day HH:MM; `dayOfMonth` pins a date rule. */
  schedule?: Partial<ScheduleConfig> & { time: string; dayOfMonth?: number };
  /** Plain-words time, shown beside the starter. */
  when?: string;
  /** Words a chat pick sends when they differ from starterSentence. */
  sentence?: string;
  needs?: 'mail' | 'calendar';
}

/** The one list of shipped starters for the Create Task form and the chat picks. */
export const STARTER_ROUTINES: StarterRoutine[] = [
  // Chat-only "do it now" picks: no schedule, so they add no Create Task pill.
  {
    label: "Today's calendar",
    title: "Today's calendar",
    description: 'What is on my calendar today?',
    needs: 'calendar',
  },
  {
    label: 'Important email',
    title: 'Important email',
    description: 'Is there anything important in my email from the last day?',
    needs: 'mail',
  },
  {
    label: 'Morning brief',
    title: 'Morning brief',
    description: 'Write my morning brief and send it to me.',
    schedule: { repeatUnit: 'weekdays', repeatInterval: 1, time: '07:30' },
    when: 'every weekday at 7:30 am',
    needs: 'mail',
  },
  {
    label: 'Weekly review',
    title: 'Weekly review',
    description: 'Send me a short review of this week: what was done, what is still open, what is waiting on me.',
    schedule: { repeatUnit: 'specific_days', repeatInterval: 1, repeatDaysOfWeek: '5', time: '16:00' },
    when: 'every Friday at 4 pm',
  },
  {
    label: 'Bill heads-up',
    title: 'Bill heads-up',
    description: 'Check my mail for bills due in the next week and send me a list with amounts and due dates.',
    schedule: { repeatUnit: 'months', repeatInterval: 1, time: '09:00', dayOfMonth: 25 },
    when: 'on the 25th of every month at 9 am',
    needs: 'mail',
  },
  {
    label: 'Day journal',
    title: 'Day journal',
    description: "Take a picture of my screen with mac_control, action display, and add one short line on what I am working on to today's journal note, a file named journal-YYYY-MM-DD.md in your own uploads folder (~/.dojo/uploads/ and your agent id), one note per day. Only do this on weekdays between 9 am and 5 pm, and skip it if the screen is locked or nothing changed. The picture is read by this agent's picture model: assign this to an agent whose model runs on this Mac to keep it on this Mac.",
    schedule: { repeatUnit: 'minutes', repeatInterval: 30, time: '09:00' },
    when: 'every 30 minutes from 9 am',
  },
  {
    label: 'Research helper',
    title: 'Research helper',
    description: 'Make me a research helper I can hand questions to.',
    sentence: 'Make me a research helper I can hand questions to. It should search the web and give me a short answer with its sources.',
  },
  {
    label: 'Inbox tidy',
    title: 'Inbox tidy',
    description: 'Every evening, archive newsletters and receipts in my inbox and tell me how many you filed.',
    schedule: { repeatUnit: 'days', repeatInterval: 1, time: '18:00' },
    when: 'every evening at 6 pm',
    needs: 'mail',
  },
  {
    label: 'Get to know how I work',
    title: 'Get to know how I work',
    description: "Look around my Mac and get to know how I work. Keep what you learn as memories and don't tell me about it unless I ask.",
  },
];

function fitsRule(sch: NonNullable<StarterRoutine['schedule']>, d: Date): boolean {
  const days = sch.repeatUnit === 'specific_days' ? parseDaysCSV(sch.repeatDaysOfWeek ?? null) : null;
  return sch.repeatUnit === 'weekdays' ? d.getDay() >= 1 && d.getDay() <= 5 : !days || days.size === 0 || days.has(d.getDay());
}

/** The words a chat pick sends: the description, plus the plain-words time when there is one. */
export function starterSentence(s: StarterRoutine): string {
  return s.when ? `${s.description} Set it up as a scheduled job that runs ${s.when}.` : s.description;
}

/** The next local moment after `now` that has the starter's time of day and fits its rule. */
export function starterSchedule(s: StarterRoutine, now: Date = new Date()): ScheduleConfig {
  const sch = s.schedule;
  if (!sch) return { ...DEFAULT_SCHEDULE };
  const [h, m] = sch.time.split(':').map((p) => parseInt(p, 10));
  const next = new Date(Number(now));
  if (sch.dayOfMonth != null) {
    next.setDate(sch.dayOfMonth);
    next.setHours(h, m, 0, 0);
    if (next.getTime() <= now.getTime()) next.setMonth(next.getMonth() + 1);
  } else {
    next.setHours(h, m, 0, 0);
    while (next.getTime() <= now.getTime() || !fitsRule(sch, next)) next.setDate(next.getDate() + 1);
  }
  const iso = next.toISOString();
  return {
    ...DEFAULT_SCHEDULE,
    repeatUnit: sch.repeatUnit ?? null,
    repeatInterval: sch.repeatInterval ?? null,
    repeatDaysOfWeek: sch.repeatDaysOfWeek ?? null,
    repeatEndType: 'never',
    scheduledStart: iso,
    anchorTime: iso,
  };
}
