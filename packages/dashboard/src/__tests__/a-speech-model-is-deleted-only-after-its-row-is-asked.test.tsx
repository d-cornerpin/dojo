// Delete on a speech model asks in its row; nothing is removed until that is answered with Delete.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';
import * as api from '../lib/api';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return {
    ...actual,
    getVoicePresets: vi.fn(async () => ({ ok: true, data: { voices: [], defaultVoice: 'v' } })),
    getVoiceModels: vi.fn(async () => ({
      ok: true,
      data: { whisper: [{ id: 'small.en', installed: true, bytes: 1 }], phonon: null, missing: [], totalDiskBytes: 0, freeDiskMb: 1 },
    })),
    getSetting: vi.fn(async () => ({ ok: true, data: { value: null } })),
    getHumeStatus: vi.fn(async () => ({ ok: true, data: { keySet: false } })),
    deleteVoiceModel: vi.fn(async () => ({ ok: true, data: { kind: 'whisper', id: 'small.en', deleted: true } })),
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

describe('deleting a speech model', () => {
  it('waits for the answer to the question in its row', async () => {
    render(<VoiceTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Speech-to-text model' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByText(/Delete this model\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.deleteVoiceModel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1]!);
    await waitFor(() => expect(api.deleteVoiceModel).toHaveBeenCalledWith('whisper', 'small.en'));
  });
});
