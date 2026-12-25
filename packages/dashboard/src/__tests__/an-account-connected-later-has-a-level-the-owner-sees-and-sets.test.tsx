// With an account already connected, the Access panel still shows what an agent may do with one connected
// later, and changing it leaves the connected account as it was.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const updateAgentConfig = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const account = { id: 'g1', kind: 'user', email: 'mine@example.test', connected: true };
  return {
    ...actual,
    updateAgentConfig,
    getAccessCatalog: vi.fn(async () => ({ ok: true, data: { categories: [], presets: [], channelGroups: {}, techniques: [] } })),
    request: vi.fn(async (path: string) => ({ ok: true, data: { accounts: path === '/google/status' ? [account] : [] } })),
  };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value };
});
vi.mock('../components/TechniqueSelector', () => ({ TechniqueSelector: () => null }));

import { AccessPanel } from '../components/AccessPanel';
import type { AgentDetail } from '@dojo/shared';

const grants = {
  v: 1,
  tools: { categories: '*', allow: [], deny: [] },
  integrations: { plaud: false, credentials: false, google: { agent: 'none', user: 'full' }, microsoft: { agent: 'none', user: 'none' } },
  channels: { master: true, imessage: 'owner', sms: 'none', voice: 'none', email: 'none', teams: 'none' },
  techniques: '*',
};
const agent = { id: 'a', name: 'Agent-One', effectiveGrants: grants, permissions: {}, toolsPolicy: null, config: {} } as unknown as AgentDetail;

describe('the access for accounts connected later', () => {
  it('is shown beside the connected ones, and lowering it does not lower them', async () => {
    updateAgentConfig.mockResolvedValue({ ok: true });
    render(<AccessPanel agent={agent} onUpdated={() => {}} manifestEditable={false} manifestNote="" />);
    ['Access', 'What it can reach'].forEach((name) => fireEvent.click(screen.getByRole('button', { name })));
    await screen.findByText('Your Google accounts connected later');
    const later = screen.getByRole('combobox', { name: 'Google your account access' }) as HTMLSelectElement;
    expect(later.value).toBe('full');

    fireEvent.change(later, { target: { value: 'none' } });
    fireEvent.click(screen.getByText('Save access'));

    await waitFor(() => expect(updateAgentConfig).toHaveBeenCalled());
    expect(updateAgentConfig.mock.calls[0]![1].grants.integrations.google).toMatchObject({ user: 'none', accounts: { g1: 'full' } });
  });
});
