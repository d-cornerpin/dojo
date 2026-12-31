// Project Only is refused until the entry's note names the project, when adding and when changing a level.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { setSetting } = vi.hoisted(() => ({ setSetting: vi.fn(async (...[key, value]: unknown[]) => ({ ok: true, data: { key, value } })) }));

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const value = JSON.stringify([{ address: 'a@example.com', name: 'A', is_primary: false, sharing_level: 'cautious' }]);
  return { ...actual, getSetting: vi.fn(async (key: string) => ({ ok: true, data: { key, value } })), setSetting };
});

import { ChannelSafeSenders } from '../components/ChannelSafeSenders';

const list = () => render(<ChannelSafeSenders configKey="teams_approved_senders" channelLabel="Teams" description="d" addressPlaceholder="p" />);
const choose = () => fireEvent.change(screen.getByLabelText('Sharing level for A'), { target: { value: 'project_only' } });

describe('Project Only', () => {
  it('is refused without a note, and saved once the note is in', async () => {
    list();
    fireEvent.click(await screen.findByText('A'));
    choose();
    expect(await screen.findByText(/is Project Only but has no description/)).toBeTruthy();
    expect(setSetting).not.toHaveBeenCalled();

    fireEvent.blur(screen.getByLabelText('Note'), { target: { value: 'kitchen remodel' } });
    await waitFor(() => expect(setSetting).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((screen.getByLabelText('Sharing level for A') as HTMLSelectElement).disabled).toBe(false));
    choose();
    await waitFor(() => expect(setSetting).toHaveBeenCalledTimes(2));
    expect(JSON.parse(setSetting.mock.calls[1][1] as string)[0]).toMatchObject({ description: 'kitchen remodel', sharing_level: 'project_only' });
  });

  it('is refused on a new entry without a note, keeping what was typed', async () => {
    setSetting.mockClear();
    list();
    fireEvent.click(await screen.findByText('Add safe teams sender'));
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'b@example.com' } });
    fireEvent.change(screen.getByLabelText('Sharing level'), { target: { value: 'project_only' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText(/"b@example.com" is Project Only but has no description/)).toBeTruthy();
    expect(setSetting).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Address') as HTMLInputElement).value).toBe('b@example.com');
  });
});
