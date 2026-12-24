import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';

const orb = vi.hoisted(() => ({
  setAlert: vi.fn(), setNoteGlyph: vi.fn(), setEmotion: vi.fn(), pulse: vi.fn(), startTask: vi.fn(), endTask: vi.fn(),
}));
vi.mock('../components/orb/OrbProvider', () => ({ useDojoOrb: () => orb }));

import { ToastProvider, useToast } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';

const Buttons = () => {
  const toast = useToast();
  return (
    <>
      <button type="button" onClick={() => toast.info('The first notice.')}>first</button>
      <button type="button" onClick={() => toast.info('The second notice.')}>second</button>
      <button type="button" onClick={() => toast.error('The save failed.')}>plain</button>
      <button type="button" onClick={() => toast.addActionToast({ message: 'Sign in again.', dedupeKey: 'k', level: 'error' })}>urgent</button>
    </>
  );
};
const viewport = (width: number) => (window as unknown as { happyDOM: { setViewport: (v: { width: number }) => void } }).happyDOM.setViewport({ width });
const press = (name: string) => fireEvent.click(screen.getByText(name));
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const mount = () => render(<ToastProvider><Buttons /><Dojo3Notifications /></ToastProvider>);

beforeEach(() => { vi.useFakeTimers(); viewport(390); });
afterEach(() => { vi.useRealTimers(); viewport(1024); });

describe('notices on a phone', () => {
  it('shows one passing notice, says how many wait, and gives the next its whole time', () => {
    mount();
    press('first');
    press('second');
    expect(screen.queryByText('The second notice.')).toBeNull();
    expect(screen.getByText('1 more')).toBeTruthy();
    wait(10_001);
    expect(screen.queryByText('The first notice.')).toBeNull();
    wait(9_000);
    expect(screen.getByText('The second notice.')).toBeTruthy();
    wait(1_001);
    expect(screen.queryByText('The second notice.')).toBeNull();
  });
  it('shows a passing notice under a standing card, and two cards at most', () => {
    mount();
    press('urgent');
    press('first');
    press('second');
    expect(screen.getByText('Sign in again.')).toBeTruthy();
    expect(screen.getByText('The first notice.')).toBeTruthy();
    expect(screen.queryByText('The second notice.')).toBeNull();
    expect(screen.getAllByText('1 more')).toHaveLength(1);
    wait(10_001);
    expect(screen.getByText('Sign in again.')).toBeTruthy();
    expect(screen.getByText('The second notice.')).toBeTruthy();
  });
  it('puts an urgent passing one in front, and the one it covered keeps its time', () => {
    mount();
    press('first');
    wait(4_000);
    press('plain');
    expect(screen.queryByText('The first notice.')).toBeNull();
    wait(15_001);
    expect(screen.queryByText('The save failed.')).toBeNull();
    wait(5_000);
    expect(screen.getByText('The first notice.')).toBeTruthy();
    wait(1_001);
    expect(screen.queryByText('The first notice.')).toBeNull();
  });
  it('holds a notice that was tapped open to be read', () => {
    mount();
    press('first');
    press('The first notice.');
    wait(60_000);
    expect(screen.getByText('The first notice.')).toBeTruthy();
  });
  it('CONTROL: a wide screen shows them all', () => {
    viewport(1280);
    mount();
    press('first');
    press('second');
    expect(screen.getByText('The first notice.')).toBeTruthy();
    expect(screen.getByText('The second notice.')).toBeTruthy();
  });
});
