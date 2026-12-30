// The installer's "done" frame can be lost; the wizard reads the state and does not stay locked.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  request: vi.fn(async (path: string) => ({ ok: true, data: path === '/migration/import/status' ? { checks: [], installing: false } : {} })),
}));
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => {} }) }));

import { ImportWizard } from '../components/ImportWizard';

afterEach(() => { vi.useRealTimers(); });

describe('the import wizard', () => {
  it('moves on and can be closed once the installer is found finished', async () => {
    vi.useFakeTimers();
    render(<ImportWizard initialStep="deps" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    await vi.waitFor(() => expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await vi.waitFor(() => expect((screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(false));
  });
});
