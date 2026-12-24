// A number on the Dojo tab is saved when the person has finished typing: "Saved" only when the server took it, the server's own sentence in
// an opened row otherwise, and nothing is sent that the field itself would refuse.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return { ...actual, getSetting: vi.fn(), setSetting: vi.fn() };
});

import * as api from '../lib/api';
import { NumberRow } from '../components/settings/SettingRow';

beforeEach(() => {
  vi.mocked(api.getSetting).mockResolvedValue({ ok: true, data: { key: 'k', value: '2' } });
  vi.mocked(api.setSetting).mockReset().mockResolvedValue({ ok: true, data: { key: 'k', value: '' } });
});

/** Types key by key, as a person does; the field still has the focus afterwards. */
const type = async (...texts: string[]): Promise<HTMLInputElement> => {
  const field = await screen.findByRole<HTMLInputElement>('spinbutton', { name: 'Helper depth' });
  field.focus();
  for (const value of texts) fireEvent.change(field, { target: { value } });
  return field;
};
const row = () => render(<NumberRow name="Helper depth" setting="spawn_max_depth" fallback={1} max={10} means="How deep." />);

describe('a number on the Dojo tab', () => {
  it('is saved once, when the person leaves the field, and says Saved', async () => {
    row();
    const field = await type('1', '10');
    expect(api.setSetting).not.toHaveBeenCalled();
    fireEvent.blur(field);
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(vi.mocked(api.setSetting).mock.calls).toEqual([['spawn_max_depth', '10']]);
  });

  it('is saved once by Enter', async () => {
    row();
    fireEvent.keyDown(await type('3'), { key: 'Enter' });
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(vi.mocked(api.setSetting).mock.calls).toEqual([['spawn_max_depth', '3']]);
  });

  it.each([[['2', '25']], [['']], [['0']], [['2', '2.5']]])('typed %j: sends nothing, says so and goes back to the saved number', async (texts) => {
    vi.mocked(api.getSetting).mockResolvedValue({ ok: true, data: { key: 'k', value: '3' } });
    row();
    const field = await type(...texts);
    fireEvent.blur(field);
    expect(await screen.findByText(/a whole number from 1 to 10/)).toBeTruthy();
    expect(field.value).toBe('3');
    expect(api.setSetting).not.toHaveBeenCalled();
  });

  it('every refusal opens the row on the reason, also after the person closed it', async () => {
    vi.mocked(api.setSetting).mockResolvedValue({ ok: false, error: 'too high' });
    row();
    fireEvent.blur(await type('9'));
    expect(await screen.findByText('too high')).toBeTruthy();
    expect(screen.queryByText('Saved')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Helper depth' }));
    expect(screen.queryByText('too high')).toBeNull();
    fireEvent.blur(await type('8'));
    expect(await screen.findByText('too high')).toBeTruthy();
  });
});
