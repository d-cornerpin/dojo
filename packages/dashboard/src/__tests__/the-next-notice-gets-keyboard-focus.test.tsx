import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider, useToast } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';

vi.mock('../components/orb/OrbProvider', async () => (await import('./helpers/stage-stubs')).orbProvider);

function List() {
  const { info } = useToast();
  return <><button onClick={() => { info('First'); info('Second'); }}>Show</button><Dojo3Notifications /></>;
}

it('continues with the following notice after a keyboard dismissal', () => {
  render(<ToastProvider><List /></ToastProvider>);
  fireEvent.click(screen.getByText('Show'));
  const [first, second] = screen.getAllByRole('button', { name: 'Dismiss notification' });
  first.focus();
  fireEvent.click(first);
  expect(document.activeElement).toBe(second);
});
