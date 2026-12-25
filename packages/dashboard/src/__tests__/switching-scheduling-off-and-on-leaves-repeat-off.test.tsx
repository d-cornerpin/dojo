// Repeat is shown on only while the schedule holds a repeat rule.

import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { TaskScheduleForm, DEFAULT_SCHEDULE } from '../components/TaskScheduleForm';

const Form = () => {
  const [value, setValue] = useState(DEFAULT_SCHEDULE);
  return <TaskScheduleForm value={value} onChange={setValue} />;
};

describe('the schedule form', () => {
  it('leaves Repeat off after scheduling is switched off and on', () => {
    render(<Form />);
    const schedule = () => screen.getByRole('switch', { name: 'Schedule this task' });
    fireEvent.click(schedule());
    fireEvent.click(screen.getByRole('switch', { name: 'Repeat' }));
    fireEvent.click(schedule());
    fireEvent.click(schedule());
    expect(screen.getByRole('switch', { name: 'Repeat' }).getAttribute('aria-checked')).toBe('false');
  });
});
