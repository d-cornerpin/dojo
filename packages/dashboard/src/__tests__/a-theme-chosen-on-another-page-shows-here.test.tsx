// A theme saved on one page reaches the others: the frame dresses this page and moves the card's mark,
// and a page that was cut off asks again when it is back.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { emitFrame, resetFrames, setReconnectCount } from './helpers/frames';

const saved = vi.hoisted(() => ({ theme: null as string | null }));
vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  getSetupStatus: async () => ({ ok: true, data: { theme: saved.theme } }),
}));
vi.mock('../hooks/useWebSocket', async () => ({ useWebSocket: (await import('./helpers/frames')).fakeUseWebSocket }));

import { ToastProvider } from '../hooks/useToast';
import { ThemeSettings } from '../components/settings/ThemeSettings';
import { useFollowTheme } from '../lib/theme';

const page = document.documentElement;
const OtherPage = () => { useFollowTheme(); return <ToastProvider><ThemeSettings /></ToastProvider>; };
const marked = (name: string) => screen.getByRole<HTMLInputElement>('radio', { name }).checked;

beforeEach(() => { resetFrames(); saved.theme = null; delete page.dataset.theme; });

describe('a theme chosen on another page', () => {
  it('shows here at once, on the page and on the card', async () => {
    render(<OtherPage />);
    act(() => emitFrame('theme:changed', { theme: 'daylight' }));
    expect(page.dataset.theme).toBe('daylight');
    await waitFor(() => expect(marked('Daylight')).toBe(true));
  });

  it('is asked for again after the connection was lost', async () => {
    const view = render(<OtherPage />);
    saved.theme = 'daylight';
    setReconnectCount(1);
    view.rerender(<OtherPage />);
    await waitFor(() => expect(page.dataset.theme).toBe('daylight'));
    await waitFor(() => expect(marked('Daylight')).toBe(true));
  });
});
