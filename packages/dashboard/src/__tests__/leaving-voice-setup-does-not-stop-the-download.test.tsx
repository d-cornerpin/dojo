// Both voice setup screens say the download goes on in the background: every model on the list is still
// asked for after the screen is gone.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../lib/door', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/door');
  return { ...actual, request: vi.fn() };
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  const stable = fakeUseWebSocket();
  return { useWebSocket: () => stable, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import { request } from '../lib/door';
import { VoiceSetupStep } from '../components/VoiceSetupStep';
import { VoiceFirstRunModal } from '../components/VoiceFirstRunModal';

const missing = [
  { kind: 'phonon', id: 'k', label: 'Voice', approxBytes: 1 },
  { kind: 'moonshine', id: 'moonshine-base', label: 'Speech', approxBytes: 1 },
];

afterEach(() => { vi.mocked(request).mockReset(); vi.useRealTimers(); });

describe.each([
  ['the setup step', <VoiceSetupStep />, /download voice models/i],
  ['the first-run window', <VoiceFirstRunModal onComplete={() => {}} onCancel={() => {}} />, /download & enable/i],
])('leaving %s mid-download', (_name, page, button) => {
  it('still asks for the next model', async () => {
    let landed = false;
    vi.mocked(request).mockImplementation((async (path: string) => ({
      ok: true,
      data: path === '/voice/models'
        ? { missing, voices: [], whisper: [], phonon: { id: 'k', installed: landed }, moonshine: { installed: landed }, freeDiskMb: 50000 }
        : { voices: [], value: null },
    })) as never);
    const { unmount } = render(page);
    const download = await screen.findByRole('button', { name: button });
    vi.useFakeTimers();
    fireEvent.click(download);
    await vi.advanceTimersByTimeAsync(100);
    unmount();
    landed = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect(vi.mocked(request).mock.calls.map(([path]) => path)).toContain('/voice/models/moonshine/moonshine-base');
  });
});
