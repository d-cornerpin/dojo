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
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => ({ ok: true, data: [] }))
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.clearToken = vi.fn(() => undefined);
  return stub;
});

import { Dojo3Composer } from '../components/Dojo3Composer';

const picture = () => [new File([new Uint8Array([1, 2, 3])], 'window.png', { type: 'image/png' })];

const mount = (files: File[]): RenderResult => render(
  <ToastProvider>
    <Dojo3Notifications />
    <Dojo3Composer agentId="primary" onSend={() => {}} incomingFiles={files} />
  </ToastProvider>,
);

// The composer cross-fades two layers (thumbs for text mode, chips for file
// mode) and BOTH are in the DOM: one staged file carries one remove button
// per layer, so a single attachment reads as two. The count that matters is
// that a re-render with the same array does not add to it.
const stagedFor = (name: string) => screen.queryAllByRole('button', { name: `Remove ${name}` });

describe('a window picture lands in the composer', () => {
  it('stages the picture the page hands in, once per array', () => {
    const files = picture();
    const view = mount(files);

    expect(stagedFor('window.png'), 'the handed-in picture is not staged').toHaveLength(2);

    // A re-render with the same array stages no second one.
    view.rerender(
      <ToastProvider>
        <Dojo3Notifications />
        <Dojo3Composer agentId="primary" onSend={() => {}} incomingFiles={files} />
      </ToastProvider>,
    );
    expect(stagedFor('window.png'), 'the same array was staged twice').toHaveLength(2);
  });
});
