// The "Use stored keys & logins" grant also lets a helper run sudo with the saved Mac password,
// so the help text of that row names sudo and still says what it did before.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { AgentDetail } from '@dojo/shared';
import { MOST_RESTRICTIVE_GRANTS } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return {
    ...actual,
    getAccessCatalog: vi.fn(async () => ({ ok: true, data: { categories: [{ id: 'files', label: 'Files', description: '', tools: [] }], techniques: [], presets: [], channelGroups: {} } })),
    request: vi.fn(async () => ({ ok: true, data: { accounts: [] } })),
    updateAgentConfig: vi.fn(async () => ({ ok: true, data: {} })),
  };
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));

import { AccessPanel } from '../components/AccessPanel';

const agent = {
  id: 'a1', name: 'Dock Desk', permissions: null, toolsPolicy: null, config: {}, equippedTechniques: [],
  effectiveGrants: JSON.parse(JSON.stringify(MOST_RESTRICTIVE_GRANTS)),
} as unknown as AgentDetail;
const panel = (
  <AccessPanel agent={agent} onUpdated={() => {}} manifestEditable manifestNote="" />
);

beforeEach(() => {
  localStorage.setItem('agent.access.collapse', JSON.stringify({ access: false, reach: false }));
});

describe('the Access panel stored keys help names sudo', () => {
  it('the stored keys & logins row names sudo and still says key store', async () => {
    render(panel);
    const item = screen.getByText('Use stored keys & logins').closest('.acx-item') as HTMLElement;
    const help = within(item).getByText(/key store/);
    expect(help.textContent).toContain('sudo');
  });
});
