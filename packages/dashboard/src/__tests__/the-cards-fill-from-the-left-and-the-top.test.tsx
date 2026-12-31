// The Channels page deals its cards: first at the left, next at the right, then under the shortest column.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../lib/api', async () => (await import('./helpers/channels-api')).channelsApi(await vi.importActual('../lib/api')));

import { ToastProvider } from '../hooks/useToast';
import * as api from '../lib/api';
import { Settings } from '../pages/Settings';
import { twilio } from './helpers/channels-api';

const CARDS = ['iMessage Bridge', 'Twilio', "Agent's Google Accounts", "User's Google Accounts", "Agent's Microsoft Accounts", "User's Microsoft Accounts"];
const USUAL = [300, 100, 90, 90, 40, 40];
const CLOSED = [...USUAL];
let width = 0;
let settle = (): void => undefined;

const cardOf = (name: string): HTMLElement => screen.getByText(name).closest<HTMLElement>('.card')!;
const head = (name: string): HTMLElement => screen.getByRole('button', { name });
const columns = (): string[] => CARDS.map((name) => /^auto \/ (\d)/.exec(cardOf(name).style.gridArea)?.[1] ?? '');
const resize = (to: number): void => { width = to; act(() => settle()); };

beforeEach(() => {
  width = 896;
  vi.stubGlobal('ResizeObserver', class { constructor(run: () => void) { settle = run; } observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    const card = this.closest<HTMLElement>('.fold');
    const closed = 70;
    const at = CLOSED[CARDS.findIndex((name) => card?.textContent?.startsWith(name))] ?? 0;
    const opened = card?.classList.contains('card--open');
    if (this.classList.contains('fold__closed')) return closed;
    if (this.classList.contains('fold__body')) return opened ? 900 : 0;
    return this === card ? at + (opened ? 900 - closed : 0) : 0;
  });
});
afterEach(() => { vi.restoreAllMocks(); CLOSED.splice(0, 6, ...USUAL); });

const open = async (): Promise<void> => {
  render(<MemoryRouter initialEntries={['/settings?tab=channels']}><ToastProvider><Settings /></ToastProvider></MemoryRouter>);
  await screen.findByText(CARDS[5]);
  await screen.findByRole('switch', { name: 'Enable Twilio' });
  await screen.findByRole('switch', { name: 'Enable iMessage Bridge' });
  await waitFor(() => expect(document.querySelector('[data-loading]')).toBeNull());   // every card has its answer
  act(() => settle());
};

describe('the cards of a page', () => {
  it('stand under the shortest column, in the order of the page', async () => {
    await open();
    expect(columns()).toEqual(['1', '2', '2', '2', '1', '2']);
    expect([...cardOf('Twilio').parentElement!.children]).toEqual(CARDS.map(cardOf));
  });

  it('take the left column when two differ by a few pixels', async () => {
    CLOSED.splice(0, 6, 100, 95, 90, 90, 40, 40);
    await open();
    expect(columns().slice(0, 3)).toEqual(['1', '2', '1']);
  });

  it('keep their column when one opens, and stand in one column on a phone', async () => {
    await open();
    const before = columns();
    fireEvent.click(head('Twilio'));
    act(() => settle());
    expect(columns()).toEqual(before);
    expect(cardOf('Twilio').style.gridArea).toContain('span 944');
    resize(340);
    expect(new Set(columns())).toEqual(new Set(['1']));
  });

  it('stand in the same places when one is open as they are dealt, so closing it leaves no hole', async () => {
    vi.mocked(api).getTwilioConfigApi.mockResolvedValueOnce({ ok: true, data: { ...twilio, webhookError: 'No address yet' } } as never);
    await open();
    const places = ['1', '2', '2', '2', '1', '2'];
    await waitFor(() => expect(head('Twilio').getAttribute('aria-expanded')).toBe('true'));
    resize(340);
    resize(896);
    expect(columns()).toEqual(places);
    fireEvent.click(head('Twilio'));
    act(() => settle());
    expect(columns()).toEqual(places);
  });

  it('are not dealt anew by something that loads after the page', async () => {
    await open();
    const before = columns();
    CLOSED[0] = 10;
    const late = document.createElement('div');
    late.dataset.loading = '';
    cardOf('Twilio').append(late);
    act(() => settle());
    late.remove();
    act(() => settle());
    CLOSED[0] = 300;
    expect(columns()).toEqual(before);
  });

  it('keep what is typed in them, and the caret, through a new number of columns', async () => {
    await open();
    fireEvent.click(head('Twilio'));
    fireEvent.click(screen.getByRole('button', { name: 'Add number' }));
    const field = screen.getByLabelText('New number');
    field.focus();
    fireEvent.change(field, { target: { value: '+1202' } });
    resize(340);
    resize(896);
    expect(screen.getByLabelText('New number')).toBe(field);
    expect((field as HTMLInputElement).value).toBe('+1202');
    expect(document.activeElement).toBe(field);
  });
});
