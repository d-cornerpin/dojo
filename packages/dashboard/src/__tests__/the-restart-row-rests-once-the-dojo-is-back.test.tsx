// After Restart, the row is usable again once the socket reconnects.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { setReconnectCount } from './helpers/frames';

vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  restartServer: vi.fn(async () => ({ ok: true, data: { mode: 'production' } })),
  listPlatformBackups: vi.fn(async () => ({ ok: true, data: { count: 0, keepDefault: 2 } })),
}));

import { ToastProvider } from '../hooks/useToast';
import { UpkeepCard } from '../components/settings/UpkeepCard';

const card = <ToastProvider><UpkeepCard /></ToastProvider>;
const restart = () => screen.getByRole('button', { name: 'Restart' }) as HTMLButtonElement;

describe('the Restart row', () => {
  it('can be used again after the reconnect', async () => {
    const { rerender } = render(card);
    fireEvent.click(restart());
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }));
    await screen.findByText(/This page reconnects by itself/);
    expect(restart().disabled).toBe(true);
    setReconnectCount(1);
    rerender(<ToastProvider><UpkeepCard /></ToastProvider>);
    expect(restart().disabled).toBe(false);
    expect(screen.queryByText(/This page reconnects by itself/)).toBeNull();
  });
});
