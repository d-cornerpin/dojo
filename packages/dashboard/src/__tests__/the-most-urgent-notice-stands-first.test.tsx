// A card that needs the person is never the one behind "N more", nor above the visible part of a scrolled list.
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('../components/orb/OrbProvider', () => ({
  useDojoOrb: () => ({ setAlert() {}, setNoteGlyph() {}, setEmotion() {}, pulse() {} }),
}));

import { ToastProvider, useToast } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';

const Arrive = () => {
  const toast = useToast();
  return (
    <>
      <button type="button" onClick={() => ['One.', 'Two.', 'Three.'].forEach((words) => toast.error(words))}>errors</button>
      <button type="button" onClick={() => toast.addActionToast({ message: 'Sign in again.', dedupeKey: 'k', level: 'error' })}>urgent</button>
    </>
  );
};

it('puts the card that needs the person before three earlier errors, in sight', () => {
  render(<ToastProvider><Arrive /><Dojo3Notifications /></ToastProvider>);
  fireEvent.click(screen.getByText('errors'));
  const list = screen.getAllByRole('alert')[0].parentElement!;
  list.scrollTop = 80;
  expect(list.scrollTop).toBe(80);
  fireEvent.click(screen.getByText('urgent'));
  const texts = screen.getAllByRole('alert').map((card) => card.textContent);
  expect(texts).toEqual(['Sign in again.', 'One.', 'Two.']);
  expect(list.scrollTop).toBe(0);
  fireEvent.scroll(list);   // a browser says so itself
  expect(screen.getByText('1 more')).toBeTruthy();
});

it('leaves the list where it is while the person is in it', () => {
  render(<ToastProvider><Arrive /><Dojo3Notifications /></ToastProvider>);
  fireEvent.click(screen.getByText('errors'));
  const list = screen.getAllByRole('alert')[0].parentElement!;
  list.scrollTop = 80;
  // The test DOM does not know :focus-within; it is answered from the real focus.
  list.matches = (selector) => selector.includes(':focus-within') && list.contains(document.activeElement);
  screen.getAllByRole('button', { name: 'Dismiss notification' })[0].focus();
  fireEvent.click(screen.getByText('urgent'));
  expect(screen.getByText('Sign in again.')).toBeTruthy();
  expect(list.scrollTop).toBe(80);
});
