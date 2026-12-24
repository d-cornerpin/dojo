// An account id is only unique within its provider: the owner's Google and Microsoft mailboxes may share one.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { ProfileTab } from '../components/settings/ProfileTab';

afterEach(() => { vi.restoreAllMocks(); });

describe('the Profile tab mailboxes', () => {
  it('lists both without a duplicate key', async () => {
    const errors = vi.spyOn(console, 'error');
    vi.mocked(api).getIdentity.mockResolvedValue({ ok: true, data: { content: '', mailboxes: [
      { address: 'owner@example.com', provider: 'google', accountId: 'user' },
      { address: 'owner@example.org', provider: 'microsoft', accountId: 'user' },
    ] } } as never);
    render(<ProfileTab />);
    expect(await screen.findByText('owner@example.org')).toBeTruthy();
    expect(screen.getByText('owner@example.com')).toBeTruthy();
    expect(errors.mock.calls.filter((c) => String(c[0]).includes('same key'))).toEqual([]);
  });
});
