// The "Always in its head" list is a draft like the rest of the Access card: nothing is sent until Save,
// Save sends it with the grants in one request, Reset drops it, and unticking then re-ticking loses nothing.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { AgentDetail } from '@dojo/shared';
import { MOST_RESTRICTIVE_GRANTS } from '@dojo/shared';

const update = vi.fn(async (_id: string, _body: Record<string, unknown>) => ({ ok: true, data: {} }));

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  getAccessCatalog: vi.fn(async () => ({ ok: true, data: { categories: [], techniques: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Bravo' }], presets: [], channelGroups: {} } })),
  request: vi.fn(async (path: string) => path.startsWith('/techniques')
    ? { ok: true, data: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Bravo' }] }
    : { ok: true, data: { accounts: [] } }),
  updateAgentConfig: (id: string, body: Record<string, unknown>) => update(id, body),
}));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));

import { AccessPanel } from '../components/AccessPanel';

const grants = JSON.parse(JSON.stringify(MOST_RESTRICTIVE_GRANTS));
grants.techniques = '*';
const agent = {
  id: 'a1', name: 'Dock Desk', permissions: null, toolsPolicy: null, config: {}, equippedTechniques: ['a'],
  effectiveGrants: grants,
} as unknown as AgentDetail;

async function open(): Promise<void> {
  render(<AccessPanel agent={agent} onUpdated={() => {}} manifestEditable={false} manifestNote="" />);
  ['Access', 'What it knows'].forEach((name) => fireEvent.click(screen.getByRole('button', { name })));
  await screen.findByRole('button', { name: 'Remove Alpha' });
}
const addBravo = () => fireEvent.change(screen.getByRole('combobox', { name: 'Technique' }), { target: { value: 'b' } });
const tickAlpha = () => fireEvent.click(screen.getByRole('checkbox', { name: 'Alpha' }));
const save = () => screen.getByRole('button', { name: 'Save access' }) as HTMLButtonElement;

beforeEach(() => { update.mockClear(); });

describe('the always-in-its-head list saves with the Access card', () => {
  it('sends nothing until Save, then sends it with the grants in one request', async () => {
    await open();
    tickAlpha();
    addBravo();
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(save());
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][1].grants).toBeTruthy();
    expect(update.mock.calls[0][1].equippedTechniques).toEqual(['a', 'b']);
  });

  it('keeps a technique that was unticked for a moment', async () => {
    await open();
    tickAlpha();
    addBravo();
    tickAlpha();
    expect(screen.getByRole('button', { name: 'Remove Alpha' })).toBeTruthy();
    fireEvent.click(save());
    expect(update.mock.calls[0][1].equippedTechniques).toEqual(['a', 'b']);
  });

  it('counts a change to the list as unsaved, and Reset drops it', async () => {
    await open();
    expect(save().disabled).toBe(true);
    addBravo();
    expect(save().disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(save().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Remove Bravo' })).toBeNull();
    expect(update).not.toHaveBeenCalled();
  });
});
