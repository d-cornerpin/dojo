// The setup wizard's one way forward: Next is shut while something needed is missing, saves what changed
// and goes on, Back keeps what was typed, and without a cloud provider Next asks first.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { useEffect, type ReactElement } from 'react';

const request = vi.hoisted(() => vi.fn(async (_path: string, _init?: { body?: string }) => ({ ok: true, data: {} })));
vi.mock('../lib/door', async () => ({ ...(await vi.importActual<Record<string, unknown>>('../lib/door')), request }));
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const ok = (data: unknown) => async () => ({ ok: true, data });
  return {
    ...actual, request, getHealth: ok({ db: 'ok' }), getProviders: vi.fn(ok([])), getModels: vi.fn(ok([])),
    getSetting: ok({ value: null }), getIdentity: ok({ content: '' }), setSetting: vi.fn(ok({})), updateIdentity: ok({}),
    generateIdentity: ok({}), getDreamingConfig: ok({ modelId: null, dreamTime: '03:00' }), updateDreamingConfig: ok({}),
  };
});
vi.mock('../hooks/useWebSocket', () => ({
  useWebSocket: () => ({ subscribe: () => () => {} }), WebSocketProvider: ({ children }: { children: ReactElement }) => children,
}));
vi.mock('../components/orb/DojoOrb', () => ({ DojoOrb: () => null }));
vi.mock('../components/SetupDeps', () => ({
  SetupDeps: ({ onReady }: { onReady?: (r: boolean) => void }) => { useEffect(() => onReady?.(true), [onReady]); return null; },
  SetupPermissions: () => null,
}));

import * as api from '../lib/api';
import { Setup } from '../pages/Setup';

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const title = (name: string) => screen.findByRole('heading', { level: 1, name });
const nextIsOpen = () => !(screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled;

const next = async (to: string) => { await waitFor(() => expect(nextIsOpen()).toBe(true)); press('Next'); await title(to); };
const type = (label: string, value: string) => fireEvent.change(screen.getAllByLabelText(label).at(-1)!, { target: { value } });
const fieldsOff = () => screen.getByLabelText('About you').closest('fieldset')!.disabled;
const toProfile = async () => {
  render(<MemoryRouter><Setup /></MemoryRouter>);
  press('Begin');
  await next('macOS Permissions');
  await next('AI Providers');
  press('Next');
  fireEvent.click(await screen.findByRole('button', { name: 'Continue without one' }));
  await next('Your Profile');
  type('Your name', 'Alex Example');
  type('About you', 'Version one.');
};
beforeEach(() => {
  for (const f of [api.setSetting, request]) vi.mocked(f).mockClear();
  vi.mocked(api.getProviders).mockResolvedValue({ ok: true, data: [] });
});

describe('the setup wizard', () => {
  it('asks without a cloud provider, saves once and goes on, and keeps what was typed', async () => {
    render(<MemoryRouter><Setup /></MemoryRouter>);
    press('Begin');
    await waitFor(() => expect(nextIsOpen()).toBe(true));
    press('Next');
    await title('macOS Permissions');
    press('Next');
    await title('AI Providers');
    press('Next');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Continue without one'));
    press('Continue without one');
    expect(document.activeElement).toBe(await title('Models'));
    await screen.findByText(/No providers yet/);
    press('Back');
    vi.mocked(api.getProviders).mockResolvedValue({ ok: true, data: [{ id: 'p1', name: 'One', type: 'anthropic', isValidated: true }] } as never);
    press('Next');
    press('Continue without one');
    await waitFor(() => expect(screen.queryByText(/No providers yet/)).toBeNull());
    press('Next');
    await title('Your Profile');
    expect(nextIsOpen()).toBe(false);
    fireEvent.change(await screen.findByLabelText('Your name'), { target: { value: 'Alex Example' } });
    fireEvent.change(screen.getByLabelText('About you'), { target: { value: 'Short answers, please.' } });
    await waitFor(() => expect(nextIsOpen()).toBe(true));
    press('Next');
    fireEvent.submit(document.getElementById('setup-your-profile')!);   // pressed twice
    await title('Main Agent');
    expect(api.setSetting).toHaveBeenCalledTimes(1);
    press('Back');
    await title('Your Profile');
    expect((screen.getByLabelText('Your name') as HTMLInputElement).value).toBe('Alex Example');
    press('Next');
    await title('Main Agent');
    expect(api.setSetting).toHaveBeenCalledTimes(1);   // nothing changed, nothing saved
  });

  it('a model it picks after the agents were saved without one is saved by the next Next', async () => {
    await toProfile();
    await next('Main Agent');
    type('Agent name', 'Scout');
    await next('Project Manager');
    type('Name', 'Tracker');
    await next('Technique Trainer');
    for (const name of ['Project Manager', 'Main Agent']) { press('Back'); await title(name); }
    press('Back');
    vi.mocked(api.getModels).mockResolvedValue({ ok: true, data: [{ id: 'm1', name: 'M1', apiModelId: 'm1', providerId: 'p', isEnabled: true }] } as never);
    const sent = () => request.mock.calls.map(([path, init]) => `${path} ${init?.body ?? ''}`).join('\n');
    await next('Main Agent');
    await screen.findByRole('option', { name: /^M1/ });
    await next('Project Manager');
    expect(sent()).toMatch(/provision-agent .*"modelId":"m1"/);
    await screen.findByRole('option', { name: /^M1/ });
    await next('Technique Trainer');
    expect(sent()).toMatch(/pm_agent_model .*m1/);
  });

  it('nothing can be typed while a save runs, and a refusal gives the keyboard back to Next', async () => {
    let answer: (r: unknown) => void = () => {};
    vi.mocked(api.setSetting).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve as typeof answer; }));
    await toProfile();
    await waitFor(() => expect(nextIsOpen()).toBe(true));
    screen.getByRole('button', { name: 'Next' }).focus();
    press('Next');
    await waitFor(() => expect(fieldsOff()).toBe(true));
    (document.activeElement as HTMLElement | null)?.blur();   // a browser does this when the button goes off
    answer({ ok: false, error: 'disk full' });
    await screen.findByText('disk full');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next' })));
    expect(fieldsOff()).toBe(false);
  });
});
