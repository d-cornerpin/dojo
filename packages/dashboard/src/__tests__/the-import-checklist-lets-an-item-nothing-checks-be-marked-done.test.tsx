// An item with nothing to press but the user's own word can be marked done.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  request: vi.fn(() => Promise.resolve({ ok: true, data: { checks: [{ id: 'provider-Claude', label: 'Sign in to Claude', status: 'action_needed', category: 'action' }] } })),
}));
const ws = { subscribe: () => () => {} };
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ws }));

import { ImportWizard } from '../components/ImportWizard';

describe('the import checklist', () => {
  it('drops a marked item from what needs the user', async () => {
    render(<ImportWizard initialStep="setup" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mark done' }));
    expect(screen.queryByText('Sign in to Claude')).toBeNull();
  });
});
