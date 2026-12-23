// The X on an attached file takes it off the screen. The composer first mounts
// under one agent id and the page re-renders it with the real one, which is when
// the quick-chat picture is handed in; a remove that keeps the first render's
// setter writes to the wrong agent's slot and the picture stays.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
import { ToastProvider } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';

// The house pattern: mock the door, never reach a live server. The composer
// itself only uploads on send, but the voice hook it mounts reads settings
// through the same door.
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import { Dojo3Composer } from '../components/Dojo3Composer';
import * as api from '../lib/api';

// Both layers (thumbs and chips) carry a remove button per staged file.
const stagedFor = (name: string) => screen.queryAllByRole('button', { name: `Remove ${name}` });

const page = (agentId: string, files?: File[]) => (
  <ToastProvider>
    <Dojo3Notifications />
    <Dojo3Composer agentId={agentId} onSend={() => {}} incomingFiles={files} />
  </ToastProvider>
);

describe('the X on an attached file removes it', () => {
  it('takes a picture that arrived under another agent id off the screen', () => {
    const picture = [new File([new Uint8Array([1, 2, 3])], 'window.png', { type: 'image/png' })];

    // The page's order: the composer mounts before the primary is known, then
    // the real id arrives with the picture already in hand.
    const view = render(page('primary'));
    view.rerender(page('the-agent-this-is-for', picture));

    expect(stagedFor('window.png'), 'the handed-in picture is not staged').not.toHaveLength(0);

    fireEvent.click(stagedFor('window.png')[0]);
    expect(stagedFor('window.png'), 'the X left the picture on screen').toHaveLength(0);

    const box = view.container.querySelector('#composerInput') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'what is this' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    expect(api.uploadFiles, 'the removed picture was uploaded anyway').not.toHaveBeenCalled();
  });
});
