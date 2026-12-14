// ── Settings → The Profile tab: a whole-document save refusal hands back both texts.
//
// The owner's own typing stays in the box, the text saved meanwhile is shown read-only under
// it, and pressing Save again builds on the newer text instead of the one he loaded.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => ({ ok: true, data: [] }))
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.clearToken = vi.fn(() => undefined);
  return stub;
});

import * as api from '../lib/api';
import { ProfileTab } from '../components/settings/ProfileTab';

const mocked = () => vi.mocked(api);

const REFUSAL = {
  ok: false as const,
  error: 'This document changed since you loaded it, so it was not saved. Reload it and make your change again.',
  status: 409,
  current: 'NEWER',
};

/** Every textbox on the page, in order: your name, your profile, and the one shown read-only. */
const boxes = () => screen.getAllByRole('textbox').map((el) => el as HTMLTextAreaElement);
const boxHolding = (value: string) => boxes().find((box) => box.value === value);
const profileSaveButton = () => within(screen.getByText('About You').closest('.tile') as HTMLElement)
  .getByRole('button', { name: 'Save' });

beforeEach(() => {
  mocked().getSetting.mockResolvedValue({ ok: true, data: { value: 'Nephew' } } as never);
  mocked().getIdentity.mockResolvedValue({ ok: true, data: { content: 'OLD' } } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('A refused profile save keeps both texts', () => {
  it('⚠ keeps the owner\'s typing and shows the text saved meanwhile under it', async () => {
    mocked().updateIdentity.mockResolvedValueOnce(REFUSAL as never);
    render(<ProfileTab />);

    await screen.findByText('About You');
    fireEvent.change(boxHolding('OLD') as HTMLTextAreaElement, { target: { value: 'MINE' } });
    fireEvent.click(profileSaveButton());

    expect(await screen.findByText(/Your profile changed since you loaded it/)).toBeTruthy();
    expect(boxHolding('MINE')?.readOnly).toBe(false);
    expect(boxHolding('NEWER')?.readOnly).toBe(true);
    expect(screen.queryByText('Load the saved version')).toBeNull();
  });

  it('⚠ saving again puts the owner\'s text on top of the newer one', async () => {
    mocked().updateIdentity.mockResolvedValueOnce(REFUSAL as never).mockResolvedValueOnce({ ok: true, data: undefined } as never);
    render(<ProfileTab />);

    await screen.findByText('About You');
    fireEvent.change(boxHolding('OLD') as HTMLTextAreaElement, { target: { value: 'MINE' } });
    fireEvent.click(profileSaveButton());
    await screen.findByText(/Your profile changed since you loaded it/);

    fireEvent.click(profileSaveButton());

    await vi.waitFor(() => {
      expect(mocked().updateIdentity.mock.calls[1]).toEqual(['USER.md', 'MINE', 'NEWER']);
      expect(screen.queryByText('Saved meanwhile')).toBeNull();
      expect(boxes().some((box) => box.value === 'NEWER')).toBe(false);
    });
  });
});
