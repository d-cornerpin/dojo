// The composer's per-file cap and the server upload route's cap are the SAME
// number, read from '@dojo/shared'. These cases pin the refusal to that shared
// constant: a file of exactly the cap is staged, one byte over is refused and
// named. The file's `size` is DEFINED rather than allocated: the cap is a
// number read off the File, and a real gigabyte would buy one comparison with
// a gigabyte of RAM.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, type RenderResult } from '@testing-library/react';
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
import { UPLOAD_FILE_CAP_BYTES } from '@dojo/shared';

/** The real toast queue, so the assertion is on the words the owner sees. */
const mount = (): RenderResult => render(
  <ToastProvider>
    <Dojo3Notifications />
    <Dojo3Composer agentId="primary" onSend={() => {}} />
  </ToastProvider>,
);

/** A file whose SIZE is a number with no bytes behind it. */
function fileOf(name: string, type: string, size: number): File {
  const file = new File(['x'], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

/** Hand the composer's own hidden picker a selection — the same door its
 *  attach button clicks (`fileInputRef.current.click()`), and the same one a
 *  drag-and-drop feeds through `addFiles`. */
function chooseFiles(view: RenderResult, ...files: File[]): void {
  const input = view.container.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, 'files', { configurable: true, get: () => files });
  fireEvent.change(input);
}

/* The composer cross-fades two layers — thumbs for text mode, chips for file
   mode — and BOTH are in the DOM; CSS picks which one you see. So "is it
   staged?" counts what either layer carries rather than one of them. */
const stagedFor = (name: string) => screen.queryAllByRole('button', { name: `Remove ${name}` });

describe('the composer at the shared caps', () => {
  it('stages a file of exactly UPLOAD_FILE_CAP_BYTES, and says nothing', () => {
    const view = mount();
    chooseFiles(view, fileOf('exactly-at-cap.zip', 'application/zip', UPLOAD_FILE_CAP_BYTES));

    expect(stagedFor('exactly-at-cap.zip'), 'a file at the cap was not staged').not.toHaveLength(0);
    expect(screen.queryByText(/limit/), 'a file at the cap was complained about').toBeNull();
  });

  it('refuses UPLOAD_FILE_CAP_BYTES plus one byte, naming the 1 GB limit', () => {
    const view = mount();
    chooseFiles(view, fileOf('one-byte-over.zip', 'application/zip', UPLOAD_FILE_CAP_BYTES + 1));

    const toast = screen.getByText(/one-byte-over\.zip/);
    expect(toast.textContent, 'the refusal does not name the 1 GB limit').toMatch(/over the 1 GB limit/);
    expect(stagedFor('one-byte-over.zip'), 'the refused file is staged anyway').toHaveLength(0);
  });
});
