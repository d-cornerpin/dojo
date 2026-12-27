// The wake phrase follows the agent's name until he types one of his own: a click in and out stores nothing fixed.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getVoicePresets: vi.fn(async () => ({ ok: true, data: { voices: [], defaultVoice: 'v1' } })),
    getVoiceModels: vi.fn(async () => ({ ok: true, data: {
      whisper: [], phonon: { id: 'k', installed: false, bytes: 0 }, defaultWhisper: 'base.en',
      defaultSttModel: 'base.en', phononLoaded: false, totalDiskBytes: 0, freeDiskMb: 50000,
    } })),
    getSetting: vi.fn(async (key: string) => ({ ok: true, data: {
      value: key === 'voice.wake_word_enabled' ? 'true' : key === 'primary_agent_name' ? 'Alpha' : null,
    } })),
    getHumeStatus: vi.fn(async () => ({ ok: true, data: { keySet: false } })),
    setSetting: vi.fn(async () => ({ ok: true, data: {} })),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const t = fakeToast();
  return { useToast: () => t.value };
});

import * as api from '../lib/api';
import { VoiceTab } from '../components/settings/VoiceTab';

const leave = async (typed: string | null): Promise<void> => {
  render(<VoiceTab />);
  fireEvent.click(await screen.findByRole('button', { name: 'Conversation' }));
  const field = await screen.findByPlaceholderText('hey alpha');
  if (typed !== null) fireEvent.change(field, { target: { value: typed } });
  fireEvent.blur(field);
  await waitFor(() => expect(api.setSetting).toHaveBeenCalled());
};

beforeEach(() => { vi.clearAllMocks(); });

describe('the wake phrase field', () => {
  it('stores nothing when it is left untouched', async () => {
    await leave(null);
    expect(api.setSetting).toHaveBeenCalledWith('voice.wake_phrase', '');
  });

  it('stores nothing when the default is typed', async () => {
    await leave(' Hey Alpha ');
    expect(api.setSetting).toHaveBeenCalledWith('voice.wake_phrase', '');
  });

  it('stores his own phrase', async () => {
    await leave('good morning');
    expect(api.setSetting).toHaveBeenCalledWith('voice.wake_phrase', 'good morning');
  });
});
