// Each failed line names what could not be read and asks again.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn() }) }));

import * as api from '../lib/api';
import { ImageGenModelCard, VideoGenModelCard } from '../components/settings/CapabilityModelCards';
import { ProfileTab } from '../components/settings/ProfileTab';
import { SETTINGS_CARDS } from '@dojo/shared';

const refused = { ok: false, error: 'Server error' } as never;

afterEach(() => { vi.clearAllMocks(); });

describe('A line that failed to load', () => {
  it('a model setting stands under its own name', async () => {
    vi.mocked(api.getSetting).mockResolvedValue(refused);
    render(<><ImageGenModelCard models={[]} /><VideoGenModelCard models={[]} /></>);

    expect(await screen.findByText(SETTINGS_CARDS.imageModel.title)).toBeTruthy();
    expect(screen.getByText(SETTINGS_CARDS.videoModel.title)).toBeTruthy();
  });

  it('the profile and the mailboxes, one read, fail in one line', async () => {
    vi.mocked(api.getSetting).mockResolvedValue({ ok: true, data: { key: 'owner_name', value: 'Tutor' } } as never);
    vi.mocked(api.getIdentity).mockResolvedValue(refused);
    render(<ProfileTab />);

    await screen.findByText(/Could not load your profile and your mailboxes/);
    const reads = vi.mocked(api.getIdentity).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(vi.mocked(api.getIdentity).mock.calls.length).toBeGreaterThan(reads));
  });
});
