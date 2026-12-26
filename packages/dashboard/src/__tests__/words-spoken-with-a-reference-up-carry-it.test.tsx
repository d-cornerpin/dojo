import { expect, it, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { fake, installFakeVoice, makeVad } from './helpers/fake-voice';

vi.mock('@ricky0123/vad-web', () => ({ MicVAD: { new: (opts: unknown) => makeVad(opts) } }));
vi.mock('onnxruntime-web', () => ({ env: { wasm: {} } }));
vi.mock('../lib/api', () => ({
  getToken: () => 't', fetchUrl: vi.fn(async () => ({ ok: false })), getSetting: async () => ({ ok: true, data: { value: '' } }),
  getVoiceModelsStatus: async () => ({ ok: true, data: { allReady: true } }),
}));
const active = vi.hoisted(() => ({
  agentName: 'Helper', agentId: 'helper', setReply: vi.fn(),
  replies: { helper: { id: 'asked', at: 0, text: 'Which train?', from: null } },
}));
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => active }));
vi.mock('../components/RoomTools', () => ({ RoomTools: () => null }));

import { Dojo3Composer } from '../components/Dojo3Composer';
import { OrbProvider } from '../components/orb/OrbProvider';
import { ToastProvider } from '../hooks/useToast';

it('names the message when the words end, and takes the reference down once they are sent', async () => {
  installFakeVoice();
  vi.stubGlobal('requestAnimationFrame', () => 0);   // the wave's own loop would never let the test's clock run
  render(<MemoryRouter><ToastProvider><OrbProvider><Dojo3Composer agentId="helper" onSend={vi.fn()} /></OrbProvider></ToastProvider></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Start voice session' }));
  await waitFor(() => expect(fake.options && fake.sockets[0]?.readyState).toBe(1), { timeout: 5000 });
  const socket = fake.sockets[0];
  await act(async () => { fake.options!.onSpeechStart(); });
  await act(async () => { fake.options!.onSpeechEnd(new Float32Array(16)); });
  expect(socket.frames).toContainEqual({ type: 'utterance_end', replyTo: 'asked' });
  await act(async () => { socket.says('voice:prompt_submitted', { replyTo: 'asked' }); });
  expect(active.setReply).toHaveBeenCalledWith('helper', undefined);
});
