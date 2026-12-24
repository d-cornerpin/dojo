// A channel's card starts closed with its state on it, and opens by its head, by a link, or because it needs the person.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../lib/api', async () => (await import('./helpers/channels-api')).channelsApi(await vi.importActual('../lib/api')));

import * as api from '../lib/api';
import { ToastProvider } from '../hooks/useToast';
import { Settings } from '../pages/Settings';
import { twilio } from './helpers/channels-api';

afterEach(() => { vi.mocked(api).getTwilioConfigApi.mockResolvedValue({ ok: true, data: twilio } as never); });

const open = async (link = ''): Promise<HTMLElement> => {
  render(<MemoryRouter initialEntries={[`/settings?tab=channels${link}`]}><ToastProvider><Settings /></ToastProvider></MemoryRouter>);
  await screen.findByRole('switch', { name: 'Enable Twilio' });
  return screen.getByRole('button', { name: 'Twilio' });
};
const isOpen = (head: HTMLElement): boolean => head.getAttribute('aria-expanded') === 'true';

describe("Twilio's card", () => {
  it('starts closed with its state and its switch, opens, and closes without losing what was typed', async () => {
    const head = await open();
    expect(isOpen(head)).toBe(false);
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Voice calls' })).toBeNull();
    fireEvent.click(head);
    expect(screen.getByRole('switch', { name: 'Voice calls' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add number' }));
    fireEvent.change(screen.getByLabelText('New number'), { target: { value: '+1202' } });
    fireEvent.click(head);
    expect(screen.queryByRole('switch', { name: 'Voice calls' })).toBeNull();
    expect(head.closest('.fold')!.querySelector('[data-unsaved="true"]')).not.toBeNull();
    fireEvent.click(head);
    expect((screen.getByLabelText('New number') as HTMLInputElement).value).toBe('+1202');
  });

  it('is opened by a link to something inside it', async () => {
    const head = await open('&section=webhook');
    await waitFor(() => expect(isOpen(head)).toBe(true));
    expect(isOpen(screen.getByRole('button', { name: "Agent's Google Accounts" }))).toBe(false);
  });

  it('opens by itself when it is on and not connected', async () => {
    vi.mocked(api).getTwilioConfigApi.mockResolvedValue({ ok: true, data: { ...twilio, configured: false, numbers: [] } } as never);
    const head = await open();
    await waitFor(() => expect(isOpen(head)).toBe(true));
    fireEvent.click(head);
    expect(screen.getByText('On, not connected')).toBeTruthy();
  });
});

describe("iMessage's card", () => {
  it('waits for a first person before its switch turns it on, and opens for that', async () => {
    await open();
    const head = await screen.findByRole('button', { name: 'iMessage Bridge' });
    fireEvent.click(await screen.findByRole('switch', { name: 'Enable iMessage Bridge' }));
    await waitFor(() => expect(isOpen(head)).toBe(true));
    expect(screen.getByText(/nobody can reach it until you add a sender/)).toBeTruthy();
    expect(api.setSetting).not.toHaveBeenCalled();
  });
});
