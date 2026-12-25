import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';

vi.mock('../components/orb/OrbProvider', async () => (await import('./helpers/stage-stubs')).orbProvider);

import { ToastProvider, useToast } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';

const Post = () => {
  const toast = useToast();
  return <button type="button" onClick={() => ['One.', 'Two.', 'Three.'].forEach((words) => toast.info(words))}>post</button>;
};
const viewport = (width: number) => (window as unknown as { happyDOM: { setViewport: (v: { width: number }) => void } }).happyDOM.setViewport({ width });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

beforeEach(() => { vi.useFakeTimers(); viewport(390); });
afterEach(() => { vi.useRealTimers(); viewport(1024); });

describe('the count of waiting notices on a phone', () => {
  it('shows them all while their time stands still, and folds when one is left', () => {
    render(<ToastProvider><Post /><Dojo3Notifications /></ToastProvider>);
    press('post');
    press('2 more');
    wait(60_000);
    expect(screen.getByText('Three.')).toBeTruthy();
    press('Show fewer');
    expect(screen.queryByText('Three.')).toBeNull();
    press('2 more');
    fireEvent.click(screen.getAllByRole('button', { name: 'Dismiss notification' })[0]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Dismiss notification' })[0]);
    expect(screen.queryByRole('button', { name: /more|fewer/ })).toBeNull();
    wait(10_001);
    expect(screen.queryByText('Three.')).toBeNull();
  });
});
