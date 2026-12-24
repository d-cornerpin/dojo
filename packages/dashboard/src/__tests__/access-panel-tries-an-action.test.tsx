// The Access panel's "try an action" box: it shows for an agent whose files and commands the owner sets, not for a
// built-in agent, and it shows the engine's answer with its reason.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { AgentDetail } from '@dojo/shared';
import { MOST_RESTRICTIVE_GRANTS } from '@dojo/shared';

const tryAgentCall = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return {
    ...actual,
    getAccessCatalog: vi.fn(async () => ({ ok: true, data: { categories: [{ id: 'files', label: 'Files', description: '', tools: [] }], techniques: [], presets: [], channelGroups: {} } })),
    request: vi.fn(async () => ({ ok: true, data: { accounts: [] } })),
    updateAgentConfig: vi.fn(async () => ({ ok: true, data: {} })),
    tryAgentCall,
  };
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));

import { AccessPanel } from '../components/AccessPanel';

const agent = {
  id: 'a1', name: 'Dock Desk', permissions: null, toolsPolicy: null, config: {}, equippedTechniques: [],
  effectiveGrants: JSON.parse(JSON.stringify(MOST_RESTRICTIVE_GRANTS)),
} as unknown as AgentDetail;
const panel = (manifestEditable: boolean) => (
  <AccessPanel agent={agent} onUpdated={() => {}} manifestEditable={manifestEditable} manifestNote="" />
);
/** Type a target into the box and press Try. */
const mount = (manifestEditable: boolean) => {
  render(panel(manifestEditable));
  fireEvent.click(screen.getByRole('button', { name: 'Access' }));
};
const tryOn = async (target: string) => {
  fireEvent.change(await screen.findByLabelText('What to try it on'), { target: { value: target } });
  fireEvent.click(screen.getByRole('button', { name: 'Try' }));
};

beforeEach(() => {
  tryAgentCall.mockReset();
});

describe('the Access panel tries an action', () => {
  it('a refused action shows the reason', async () => {
    tryAgentCall.mockResolvedValue({ ok: true, data: { outcome: 'refused', reason: 'file_read not allowed for path: /etc/hosts' } });
    mount(true);
    await tryOn('/etc/hosts');
    expect(await screen.findByText('It would be refused: file_read not allowed for path: /etc/hosts')).toBeTruthy();
    expect(tryAgentCall).toHaveBeenCalledWith('a1', 'read', '/etc/hosts');
  });

  it('a held action reads as waiting for approval', async () => {
    tryAgentCall.mockResolvedValue({ ok: true, data: { outcome: 'held', reason: 'would wait for approval before it runs' } });
    mount(true);
    fireEvent.change(await screen.findByLabelText('Action to try'), { target: { value: 'run' } });
    await tryOn('git reset --hard');
    expect(await screen.findByText('It would wait for approval before it runs.')).toBeTruthy();
    expect(tryAgentCall).toHaveBeenCalledWith('a1', 'run', 'git reset --hard');
  });

  it('shows no box for an agent whose files and commands the dojo sets', async () => {
    mount(false);
    await screen.findByText('Save access');
    expect(screen.queryByLabelText('What to try it on')).toBeNull();
  });
});
