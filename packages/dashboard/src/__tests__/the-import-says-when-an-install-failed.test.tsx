// The installer's step names a failed run instead of "Installed."
import { describe, it, expect, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';

const handlers = new Map<string, (e: unknown) => void>();
vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  // The status read never answers, so the wizard stays on the installer's step.
  request: vi.fn((path: string) => path === '/migration/import/status' ? new Promise(() => {}) : Promise.resolve({ ok: true, data: {} })),
}));
const ws = { subscribe: (type: string, cb: (e: unknown) => void) => { handlers.set(type, cb); return () => {}; } };
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ws }));

import { ImportWizard } from '../components/ImportWizard';

describe('the import wizard', () => {
  it('says that some installs failed', async () => {
    render(<ImportWizard initialStep="deps" />);
    await act(async () => { handlers.get('migration:depsetup')?.({ type: 'migration:depsetup', data: { done: true, ok: false } }); });
    expect(screen.getByText('Some installs failed')).toBeTruthy();
    expect(screen.queryByText('Installed.')).toBeNull();
  });
});
