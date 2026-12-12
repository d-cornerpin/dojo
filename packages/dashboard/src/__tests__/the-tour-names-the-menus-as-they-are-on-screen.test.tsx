// The tour names each menu button and card by the name it actually has on screen.
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DojoTutorial } from '../components/DojoTutorial';

describe('the tour names the menus as they are on screen', () => {
  it('calls the providers sync button and the Google card by their real names', () => {
    render(<DojoTutorial onClose={() => undefined} />);

    fireEvent.click(screen.getByRole('button', { name: 'Providers' }));
    expect(screen.getByText(/Sync Models and Pricing/)).toBeTruthy();
    expect(screen.queryByText(/Sync Models & Pricing/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Email & messaging' }));
    expect(screen.getByText(/Agent's Google Accounts/)).toBeTruthy();
  });
});