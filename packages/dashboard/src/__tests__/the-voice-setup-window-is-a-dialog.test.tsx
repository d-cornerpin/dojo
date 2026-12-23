// The voice setup window is a named dialog with the shared close; Escape and that close both leave it.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getVoiceModels: vi.fn(async () => ({ ok: true, data: { missing: [{ kind: 'phonon', id: 'k', label: 'Voice', approxBytes: 1 }], freeDiskMb: 50000 } })),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import { VoiceFirstRunModal } from '../components/VoiceFirstRunModal';

describe('the voice setup window', () => {
  it('is a dialog that Close and Escape both leave', async () => {
    const onCancel = vi.fn();
    render(<VoiceFirstRunModal onComplete={() => {}} onCancel={onCancel} />);
    await screen.findByRole('button', { name: /download & enable/i });
    const dialog = screen.getByRole('dialog', { name: 'Set up voice mode' });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });
});
