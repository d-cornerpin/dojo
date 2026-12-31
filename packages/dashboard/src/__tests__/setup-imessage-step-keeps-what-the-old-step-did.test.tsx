// The wizard's iMessage step goes on when left off, shuts Next while an edit is unsaved, and is honest about the welcome text.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const welcome = vi.hoisted(() => ({ result: { ok: true, data: {} } as { ok: boolean; data?: unknown; error?: string } }));
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return {
    ...actual,
    getSetting: vi.fn(async () => ({ ok: true, data: { value: null } })),
    setSetting: vi.fn(async (key: string, value: string) => ({ ok: true, data: { key, value } })),
    request: vi.fn(async (path: string) => (String(path).includes('/system/imessage/welcome') ? welcome.result : { ok: true, data: {} })),
  };
});

import * as api from '../lib/api';
import { IMessageStep } from '../pages/Setup';
import { nextButton, pressNext, renderStep } from './helpers/setup-step';

beforeEach(() => { vi.mocked(api.setSetting).mockClear(); welcome.result = { ok: true, data: {} }; });

const enableAndAddOwner = async () => {
  fireEvent.click(await screen.findByRole('checkbox', { checked: false }));
  fireEvent.click(screen.getByRole('button', { name: /Add sender/ }));
  fireEvent.change(screen.getByPlaceholderText('+12025550110 or user@example.com'), { target: { value: '+12025550111' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add sender' }));
};

describe('the setup iMessage step', () => {
  it('left off, Next goes on and nothing is saved', async () => {
    const goneOn = vi.fn();
    renderStep(IMessageStep, goneOn);
    await pressNext();
    await waitFor(() => expect(goneOn).toHaveBeenCalled());
    expect(api.setSetting).not.toHaveBeenCalled();
  });
  it('an unsaved edit shuts Next; switched off again after a save, Next saves that and goes on', async () => {
    const goneOn = vi.fn();
    renderStep(IMessageStep, goneOn);
    await enableAndAddOwner();
    await waitFor(() => expect(nextButton().disabled).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: /Save and test/ }));
    await screen.findByText(/iMessage is set up/);
    expect(goneOn).not.toHaveBeenCalled();   // the result of the test can be read
    fireEvent.click(screen.getByRole('checkbox', { checked: true }));
    await pressNext();
    await waitFor(() => expect(goneOn).toHaveBeenCalled());
    expect(vi.mocked(api.setSetting).mock.calls.filter((c) => c[0] === 'imessage_enabled').at(-1)?.[1]).toBe('false');
  });
  it('a welcome text that goes says configured, in the green box', async () => {
    render(<IMessageStep />);
    await enableAndAddOwner();
    fireEvent.click(screen.getByRole('button', { name: /Save and test/ }));
    expect((await screen.findByText(/iMessage is set up/)).closest('[role="status"]')).toBeTruthy();
  });
  it('a welcome text that fails shows as a failure and never as configured', async () => {
    welcome.result = { ok: false, error: 'no permission' };
    render(<IMessageStep />);
    await enableAndAddOwner();
    fireEvent.click(screen.getByRole('button', { name: /Save and test/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('the welcome message did not send: no permission');
    expect(screen.queryByText(/configured!/)).toBeNull();
  });
});
