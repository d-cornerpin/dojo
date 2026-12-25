// What the server files as automated but not ok still counts: the banner stays and the
// wizard does not claim the Mac matches.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const checks = [
  { id: 'ollama', label: 'Ollama not installed yet', status: 'action_needed', category: 'automated', cta: { type: 'run_installer', label: 'Re-run installer' } },
  { id: 'ollama-model-small', label: 'small', status: 'action_needed', category: 'automated' },
];
vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  request: vi.fn(async () => ({ ok: true, data: { checks, dismissed: false } })),
}));
const ws = { subscribe: () => () => {} };
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ws }));

import { PostMigrationBanner } from '../components/PostMigrationBanner';

describe('an import with a missing local model', () => {
  it('keeps Resume, and the wizard counts what is left', async () => {
    render(<PostMigrationBanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume setup' }));
    expect(await screen.findByText('1 item needs you, plus 1 model to download.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Re-run installer' }).closest('details')).toBeNull();
  });
});
