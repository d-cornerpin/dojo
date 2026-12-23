// The local voice pulldown lists the voices the Mac can speak, under their groups. A saved voice that is an
// imported file cannot be spoken, so the default shows and is what Preview plays.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';
import * as api from '../lib/api';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return {
    ...actual,
    getVoicePresets: vi.fn(async () => ({
      ok: true,
      data: {
        defaultVoice: 'east',
        voices: [
          { id: 'zoey', name: 'Zoey', group: 'US women' },
          { id: 'east', name: 'Easton', group: 'US men' },
          { id: 'am_mine', name: 'Narrator', custom: true },
        ],
      },
    })),
    getVoiceModels: vi.fn(async () => ({ ok: true, data: { whisper: [], phonon: null, missing: [], totalDiskBytes: 0, freeDiskMb: 1 } })),
    getSetting: vi.fn(async (key: string) => ({ ok: true, data: { value: key === 'voice.preferred_voice' ? 'am_mine' : null } })),
    getHumeStatus: vi.fn(async () => ({ ok: true, data: { keySet: false } })),
    fetchVoicePreview: vi.fn(async () => { throw new Error('no sound here'); }),
  };
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const t = fakeToast();
  return { useToast: () => t.value };
});

import { VoiceTab } from '../components/settings/VoiceTab';

beforeEach(() => { resetFrames(); });

describe('the local voice pulldown', () => {
  it('lists groups without the imported voice and previews the default in its place', async () => {
    render(<VoiceTab />);
    const select = (await screen.findByRole('combobox', { name: 'Voice' })) as HTMLSelectElement;
    expect([...select.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['US women', 'US men']);
    expect([...select.options].map((o) => o.text)).toEqual(['Zoey', 'Easton (default)']);
    expect(select.value).toBe('east');
    fireEvent.click(screen.getAllByRole('button', { name: 'Preview' })[0]!);
    await screen.findByText('no sound here');
    await waitFor(() => expect(api.fetchVoicePreview).toHaveBeenCalledWith('east', 1));
  });
});
