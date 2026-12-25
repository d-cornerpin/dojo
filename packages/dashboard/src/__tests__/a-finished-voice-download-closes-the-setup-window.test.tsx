// The install call's own answer finishes voice setup: the progress frames lost with a socket do not hold it.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getVoiceModels: vi.fn(async () => ({ ok: true, data: { missing: [{ kind: 'phonon', id: 'k', label: 'Voice', approxBytes: 1 }], freeDiskMb: 50000 } })),
    installMissingVoiceModels: vi.fn(async () => ({ ok: true, data: null })),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import { VoiceFirstRunModal } from '../components/VoiceFirstRunModal';

describe('voice setup after a download that succeeded', () => {
  it('hands on to voice with no progress frame at all', async () => {
    const onComplete = vi.fn();
    render(<VoiceFirstRunModal onComplete={onComplete} onCancel={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /download & enable/i }));
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1), { timeout: 3000 });
  });
});
