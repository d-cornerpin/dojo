// Settings > Voice: the Cloud tab shows without a key and is not stored then; saving the key stores it.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getVoicePresets: vi.fn(async () => ({ ok: true, data: { voices: [], defaultVoice: 'v1' } })),
    getSetting: vi.fn(async (k: string) => ({ ok: true, data: { key: k, value: null } })),
    getHumeStatus: vi.fn(async () => ({ ok: true, data: { keySet: false } })),
    listHumeVoices: vi.fn(async () => ({ ok: true, data: { voices: [] } })),
    getVoiceModels: vi.fn(async () => ({ ok: false, error: 'not here' })),
  }, () => ({ ok: true, data: null }));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value };
});

import * as api from '../lib/api';
import { VoiceTab } from '../components/settings/VoiceTab';

describe('the first Hume key', () => {
  it('stores the cloud engine once the key is accepted, not before', async () => {
    render(<VoiceTab />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Cloud (Hume)' }));
    expect(api.setSetting).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Hume API key', { selector: 'input' }), { target: { value: 'k-example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(api.setSetting).toHaveBeenCalledWith('voice.tts_engine', 'cloud'));
  });
});
