// The Theme card: a tap dresses the whole page and saves the choice, a refused save takes it back,
// and a value the Dojo does not know shows Rice Paper.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const saved = vi.hoisted(() => ({ theme: null as string | null, refuse: false }));
vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  setSetting: async (key: string, value: string) => {
    if (saved.refuse) return { ok: false, error: 'the disk is full' };
    if (key === 'theme') saved.theme = value;
    return { ok: true, data: { key, value } };
  },
  getSetupStatus: async () => ({ ok: true, data: { isFirstRun: false, setupCompleted: true, steps: {}, theme: saved.theme } }),
}));

import { ToastProvider, useToast } from '../hooks/useToast';
import { ThemeSettings } from '../components/settings/ThemeSettings';
import { startTheme } from '../lib/theme';

const page = document.documentElement;
const Notices = () => <>{useToast().toasts.map((t) => <p key={t.id}>{t.message}</p>)}</>;
const card = () => render(<ToastProvider><ThemeSettings /><Notices /></ToastProvider>);
const radio = (name: string) => screen.getByRole<HTMLInputElement>('radio', { name });

/** A page opened anew, here or on another device. */
async function openAgain(): Promise<void> {
  cleanup();
  delete page.dataset.theme;
  await startTheme();
  card();
}

beforeEach(() => { saved.theme = null; saved.refuse = false; delete page.dataset.theme; });

describe('the Theme card', () => {
  it('offers ten themes and starts on Rice Paper', () => {
    card();
    expect(screen.getAllByRole('radio')).toHaveLength(10);
    expect(radio('Rice Paper').checked).toBe(true);
  });

  it('changes the page at once, and a page opened later wears the same theme', async () => {
    card();
    fireEvent.click(radio('Kiln'));
    expect(page.dataset.theme).toBe('kiln');
    await waitFor(() => expect(saved.theme).toBe('kiln'));
    await openAgain();
    expect(page.dataset.theme).toBe('kiln');
    expect(radio('Kiln').checked).toBe(true);
  });

  it('goes back when the save is refused, and says why', async () => {
    card();
    saved.refuse = true;
    fireEvent.click(radio('Pine'));
    expect(await screen.findByText(/the disk is full/)).toBeTruthy();
    expect(page.dataset.theme).toBe('rice');
    expect(radio('Rice Paper').checked).toBe(true);
  });

  it('shows Rice Paper for a value it does not know', async () => {
    saved.theme = 'nosuch';
    await openAgain();
    expect(radio('Rice Paper').checked).toBe(true);
  });
});
