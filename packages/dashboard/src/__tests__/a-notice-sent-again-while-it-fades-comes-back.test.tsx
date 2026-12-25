// The same words sent while the dismissed card still fades are a new notice.
import { expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../components/orb/OrbProvider', async () => (await import('./helpers/stage-stubs')).orbProvider);

import { ToastProvider, useToast } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';

const Post = () => {
  const { info } = useToast();
  return <button onClick={() => info('Saved.')}>post</button>;
};

it('shows it again', async () => {
  let faded = () => {};
  const finished = new Promise<void>((done) => { faded = done; });
  Element.prototype.getAnimations = () => [{ animationName: 'leave', finished }] as never;
  render(<ToastProvider><Post /><Dojo3Notifications /></ToastProvider>);
  fireEvent.click(screen.getByText('post'));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
  fireEvent.click(screen.getByText('post'));
  await act(async () => { faded(); await finished; });
  expect(screen.getAllByText('Saved.')).toHaveLength(1);
});
