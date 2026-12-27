// A technique list that could not be read says so with a Retry, and the chosen ones come back with it.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const request = vi.fn();
vi.mock('../lib/api', () => ({ request: () => request() }));

import { TechniqueSelector } from '../components/TechniqueSelector';

it('shows Retry, then the chosen technique', async () => {
  request.mockResolvedValue({ ok: false, error: 'x' });
  render(<TechniqueSelector selected={['t1']} onChange={() => undefined} />);
  expect(await screen.findByText(/Could not load the techniques/)).toBeTruthy();

  request.mockResolvedValue({ ok: true, data: [{ id: 't1', name: 'Weekly review' }] });
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Weekly review')).toBeTruthy();
});
