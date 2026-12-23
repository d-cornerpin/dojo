import { it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LoadFailed } from '..';

it.each(['The database is busy.', 'The database is busy'])('ends the reason "%s" with one full stop', (error) => {
  render(<LoadFailed what="the settings" error={error} onRetry={() => {}} />);
  expect(screen.getByRole('alert').textContent).toBe('Could not load the settings: The database is busy. Retry');
});
