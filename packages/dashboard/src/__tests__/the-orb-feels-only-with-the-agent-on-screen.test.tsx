// The orb speaks for the agent on screen: another agent's trouble and the last agent's mood do not show on it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { emitFrame, resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => ({ useWebSocket: (await import('./helpers/frames')).fakeUseWebSocket }));
vi.mock('../hooks/useToast', async () => {
  const stub = (await import('./helpers/frames')).fakeToast();
  return { useToast: () => stub.value };
});
vi.mock('../components/orb/DojoOrb', () => ({ DojoOrb: () => null }));
vi.mock('../components/PresenceProvider', () => ({ 
  usePresence: () => ({ isAway: true }), PresenceProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../components/orb/OrbProvider', async () => ({
  ...(await import('./helpers/stage-stubs')).orbProvider,
  OrbProvider: ({ children }: { children: unknown }) => children,
}));

import { orb } from './helpers/stage-stubs';
import { chatPage } from './helpers/chat-shell';

const say = (content: string) => act(() => emitFrame('chat:message', {
  agentId: 'primary', message: { id: content, role: 'assistant', content, createdAt: new Date().toISOString() },
}));

beforeEach(async () => {
  resetFrames();
  render(chatPage);
  await waitFor(() => expect(orb.setRest).toHaveBeenCalledWith('sleepy'));
  orb.setEmotion.mockClear();
});

describe('the mood of the orb', () => {
  it('is untouched by an error of another agent or of the Dojo', () => {
    act(() => emitFrame('chat:error', { agentId: 'agent-two', error: 'The model did not answer.', severity: 'error' }));
    act(() => emitFrame('chat:error', { agentId: 'platform', error: 'All is well again.', severity: 'info' }));
    expect(orb.setEmotion).not.toHaveBeenCalled();
  });

  it("takes a reply's mood, never sleepy, and drops it when another agent comes on screen", () => {
    say('((mood: sleepy)) Good night.');
    expect(orb.setEmotion).not.toHaveBeenCalled();
    say('((mood: joyous)) Done.');
    expect(orb.setEmotion).toHaveBeenLastCalledWith('joyous');
    fireEvent.click(screen.getByText('switch-agent'));
    expect(orb.setEmotion).toHaveBeenLastCalledWith(null);
  });
});
