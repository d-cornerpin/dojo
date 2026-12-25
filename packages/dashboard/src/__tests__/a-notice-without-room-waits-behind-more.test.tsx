// A low list shows one card whole and none in part. The next is counted, keeps its time, and has all of it once seen.
import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../components/orb/OrbProvider', async () => (await import('./helpers/stage-stubs')).orbProvider);

import { ToastProvider, useToast } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';

const Post = () => {
  const toast = useToast();
  return <button type="button" onClick={() => ['One.', 'Two.'].forEach((words) => toast.info(words))}>post</button>;
};
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('says that a second notice is there and does not let it end unseen', () => {
  vi.useFakeTimers();
  const place = (el: Element) => [...(el.parentElement?.children ?? [])].indexOf(el);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(72);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(69);
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) { return 75 * place(this); });
  render(<ToastProvider><Post /><Dojo3Notifications /></ToastProvider>);
  fireEvent.click(screen.getByText('post'));
  expect(screen.getByText('1 more')).toBeTruthy();
  const seen = (words: string) => screen.getByText(words).closest<HTMLElement>('.toast')!.style.visibility !== 'hidden';
  expect([seen('One.'), seen('Two.')]).toEqual([true, false]);
  wait(10_001);
  expect(screen.queryByText('One.')).toBeNull();
  expect(screen.queryByText('1 more')).toBeNull();
  wait(9_000);
  expect(seen('Two.')).toBe(true);
  wait(1_001);
  expect(screen.queryByText('Two.')).toBeNull();
});
