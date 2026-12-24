// The first-run profile step only goes on
// when the server actually stored the name and the "about you" text.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return {
    ...actual,
    getSetting: vi.fn(async () => ({ ok: true, data: { value: null } })),
    getIdentity: vi.fn(async () => ({ ok: true, data: { content: '' } })),
    setSetting: vi.fn(async () => ({ ok: false, error: 'disk full' })),
    updateIdentity: vi.fn(async () => ({ ok: true, data: {} })),
  };
});

import * as api from '../lib/api';
import { YourProfileStep } from '../pages/SetupProfileStep';
import { pressNext, renderStep } from './helpers/setup-step';

const fillAndSave = async () => {
  const goneOn = vi.fn();
  renderStep(YourProfileStep, goneOn);
  fireEvent.change(screen.getByPlaceholderText(/Your name/), { target: { value: 'Tutor' } });
  fireEvent.change(screen.getByPlaceholderText(/small tech company/), { target: { value: 'I like short answers' } });
  await pressNext();
  return goneOn;
};

beforeEach(() => {
  vi.mocked(api.setSetting).mockReset();
  vi.mocked(api.updateIdentity).mockReset();
  vi.mocked(api.updateIdentity).mockResolvedValue({ ok: true, data: {} } as never);
});

describe('profile step honesty', () => {
  it('shows the refusal and stays', async () => {
    vi.mocked(api.setSetting).mockResolvedValue({ ok: false, error: 'disk full' } as never);
    const goneOn = await fillAndSave();
    await screen.findByText('disk full');
    expect(goneOn).not.toHaveBeenCalled();
    expect(api.updateIdentity).not.toHaveBeenCalled();
  });

  it('a second refusal, after the name was stored, stays too and keeps what was typed', async () => {
    vi.mocked(api.setSetting).mockResolvedValue({ ok: true, data: {} } as never);
    vi.mocked(api.updateIdentity).mockResolvedValue({ ok: false, error: 'file locked' } as never);
    const goneOn = await fillAndSave();
    await screen.findByText('file locked');
    expect(goneOn).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('I like short answers')).toBeTruthy();
  });

  it('goes on when every call is accepted', async () => {
    vi.mocked(api.setSetting).mockResolvedValue({ ok: true, data: {} } as never);
    const goneOn = await fillAndSave();
    await waitFor(() => expect(goneOn).toHaveBeenCalled());
  });
});
