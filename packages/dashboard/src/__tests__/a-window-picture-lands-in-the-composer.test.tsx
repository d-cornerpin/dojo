// The quick-chat window picture arrives as a prop: another part of the page
// hands the composer a file. Each array is added exactly once, even when the
// composer re-renders with the same array (`addFiles` changes identity).

import { describe, it, expect, vi } from 'vitest';
import { render, screen, type RenderResult } from '@testing-library/react';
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

const picture = () => [new File([new Uint8Array([1, 2, 3])], 'window.png', { type: 'image/png' })];

const mount = (files: File[]): RenderResult => render(
  <ToastProvider>
    <Dojo3Notifications />
    <Dojo3Composer agentId="primary" onSend={() => {}} incomingFiles={files} />
  </ToastProvider>,
);

// Each file has two representations, a thumbnail and a chip. Only one can be reached at a time.
const checkPicture = () => {
  const name = 'Remove window.png';
  expect(screen.getAllByRole('button', { name, hidden: true })).toHaveLength(2);
  expect(screen.getAllByRole('button', { name })).toHaveLength(1);
};

describe('a window picture lands in the composer', () => {
  it('stages the picture the page hands in, once per array', () => {
    const files = picture();
    const view = mount(files);

    checkPicture();

    // A re-render with the same array stages no second one.
    view.rerender(
      <ToastProvider>
        <Dojo3Notifications />
        <Dojo3Composer agentId="primary" onSend={() => {}} incomingFiles={files} />
      </ToastProvider>,
    );
    checkPicture();
  });
});
