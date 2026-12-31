// "Download voice models" cannot be pressed before the list of models has arrived.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

const arrive = vi.hoisted(() => ({ models: (_: unknown) => {} }));

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return {
    ...actual,
    getVoicePresets: vi.fn(async () => ({ ok: true, data: { voices: [], defaultVoice: '' } })),
    getSetting: vi.fn(async () => ({ ok: true, data: { value: null } })),
    getVoiceModels: vi.fn(() => new Promise((resolve) => { arrive.models = resolve; })),
  };
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import { VoiceSetupStep } from '../components/VoiceSetupStep';

describe('the voice download button', () => {
  it('is off until the model list arrives, then on', async () => {
    render(<VoiceSetupStep />);
    const button = () => screen.getByRole('button', { name: 'Download voice models' }) as HTMLButtonElement;
    expect(button().disabled).toBe(true);

    arrive.models({ ok: true, data: { phonon: { installed: false }, missing: [{ kind: 'phonon', id: 'k', label: 'Voice', approxBytes: 1 }] } });
    await waitFor(() => expect(button().disabled).toBe(false));
  });
});
