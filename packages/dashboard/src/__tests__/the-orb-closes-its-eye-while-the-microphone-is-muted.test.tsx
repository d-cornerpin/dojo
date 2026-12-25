// Muted in place of listening: the orb closes its eye and no microphone level reaches it; speaking keeps its own look.
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

const voice = vi.hoisted(() => ({
  enabled: true, muted: false, state: 'listening', audioLevel: 0.4, error: null, partialTranscript: '', finalTranscript: '',
}));
vi.mock('../hooks/useVoiceMode', () => ({ useVoiceMode: () => ({ ...voice }) }));
vi.mock('../components/orb/OrbProvider', async () => (await import('./helpers/stage-stubs')).orbProvider);
vi.mock('../hooks/useWebSocket', async () => (await import('./helpers/stage-stubs')).socket);
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import { orb } from './helpers/stage-stubs';
import { ToastProvider } from '../hooks/useToast';
import { Dojo3Composer } from '../components/Dojo3Composer';

const page = () => <ToastProvider><Dojo3Composer agentId="primary" onSend={() => {}} /></ToastProvider>;

describe('the orb during a voice session', () => {
  it('follows the mute button', () => {
    const { rerender } = render(page());
    expect(orb.setState).toHaveBeenLastCalledWith('listening');
    expect(orb.setEnv).toHaveBeenLastCalledWith(0.4);
    voice.muted = true;
    rerender(page());
    expect(orb.setState).toHaveBeenLastCalledWith('muted');
    expect(orb.setEnv).toHaveBeenLastCalledWith(null);
    voice.state = 'speaking';
    rerender(page());
    expect(orb.setState).toHaveBeenLastCalledWith('speaking');
  });
});
