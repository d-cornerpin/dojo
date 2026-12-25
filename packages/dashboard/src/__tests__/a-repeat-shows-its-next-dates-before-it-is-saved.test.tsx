// A repeating schedule shows the dates the server works out for it while it is not saved, and only then.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { Task } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return { ...actual, previewSchedule: vi.fn() };
});

import * as api from '../lib/api';
import { TaskScheduleForm, DEFAULT_SCHEDULE } from '../components/TaskScheduleForm';
import { ScheduleEditor } from '../components/TaskDetails';

describe('the schedule form', () => {
  it('lists the next runs of a repeat that is not saved', async () => {
    vi.mocked(api.previewSchedule).mockResolvedValue({ ok: true, data: { runs: ['2099-03-02T17:00:00.000Z', '2099-03-03T17:00:00.000Z'] } });
    render(<TaskScheduleForm onChange={vi.fn()} value={{ ...DEFAULT_SCHEDULE, scheduledStart: '2099-03-01T17:00:00.000Z', repeatInterval: 1, repeatUnit: 'weekdays' }} />);
    expect(await screen.findByText(/Mar 2/)).toBeTruthy();
    expect(screen.getByText(/Mar 3/)).toBeTruthy();
    expect(api.previewSchedule).toHaveBeenCalledWith(expect.objectContaining({ repeat_unit: 'weekdays', anchor_time: '2099-03-01T17:00:00.000Z' }));
  });

  it('shows no dates for an ended routine nobody is editing, and shows them after a change', async () => {
    vi.mocked(api.previewSchedule).mockClear().mockResolvedValue({ ok: true, data: { runs: ['2099-03-02T17:00:00.000Z'] } });
    const ended = {
      id: 't1', scheduledStart: '2099-03-01T17:00:00.000Z', repeatInterval: 1, repeatUnit: 'days',
      repeatEndType: 'never', scheduleStatus: 'completed', nextRunAt: null, isPaused: true, runCount: 4,
    } as unknown as Task;
    render(<ScheduleEditor task={ended} onUpdate={vi.fn()} />);
    await act(async () => {});
    expect(api.previewSchedule).not.toHaveBeenCalled();
    expect(screen.queryByText('Next runs')).toBeNull();

    fireEvent.change(screen.getByLabelText('Repeat every'), { target: { value: '2' } });
    expect(await screen.findByText(/Mar 2/)).toBeTruthy();
    expect(api.previewSchedule).toHaveBeenCalledWith(expect.objectContaining({ repeat_interval: 2, taskId: 't1' }));
  });
});
