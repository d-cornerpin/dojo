// The long Voice cards start closed with their state on them, and open by a link to a row inside or for a need.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const ok = (data: unknown) => vi.fn(async () => ({ ok: true, data }));
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getVoicePresets: ok({ voices: [], defaultVoice: 'v' }),
    getVoiceModels: ok({ whisper: [{ id: 'small.en', installed: false, bytes: 0 }], whisperBinaryAvailable: true, moonshine: { installed: true, bytes: 1 }, phonon: null, totalDiskBytes: 0, freeDiskMb: 1 }),
    getSetting: ok({ value: null }),
    getHumeStatus: ok({ keySet: false }),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});

import * as api from '../lib/api';
import { ToastProvider } from '../hooks/useToast';
import { Settings } from '../pages/Settings';

const show = (link = '') => render(<MemoryRouter initialEntries={[`/settings?tab=voice${link}`]}><ToastProvider><Settings /></ToastProvider></MemoryRouter>);
const isOpen = async (name: string): Promise<boolean> => (await screen.findByRole('button', { name })).getAttribute('aria-expanded') === 'true';

describe('the Voice tab', () => {
  it('starts Conversation and the speech model closed, each saying where it stands', async () => {
    show();
    expect(await isOpen('Conversation')).toBe(false);
    expect(await isOpen('Speech-to-text model')).toBe(false);
    expect(screen.getByText('Quick, wake word off')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Enable wake word' })).toBeNull();
  });

  it('opens Conversation for a link to the wake word', async () => {
    show('&section=Wake%20word');
    await waitFor(async () => expect(await isOpen('Conversation')).toBe(true));
  });

  it('opens the speech model card when the model in use is not on this Mac', async () => {
    vi.mocked(api.getSetting).mockImplementation((async (key: string) => ({ ok: true, data: { value: key === 'voice.stt_model' ? 'small.en' : null } })) as never);
    show();
    await waitFor(async () => expect(await isOpen('Speech-to-text model')).toBe(true));
  });
});
