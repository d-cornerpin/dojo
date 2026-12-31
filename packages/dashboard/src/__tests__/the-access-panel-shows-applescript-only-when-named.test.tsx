// An agent that holds only "*" has no AppleScript, and the switch says so.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { AgentDetail } from '@dojo/shared';
import { MOST_RESTRICTIVE_GRANTS } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return {
    ...actual,
    getAccessCatalog: vi.fn(async () => ({ ok: true, data: { categories: [], techniques: [], presets: [], channelGroups: {} } })),
    request: vi.fn(async () => ({ ok: true, data: { accounts: [] } })),
  };
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));

import { AccessPanel } from '../components/AccessPanel';

const show = (control: string[]) => {
  const agent = {
    id: 'a1', name: 'Dock Desk', permissions: { system_control: control }, toolsPolicy: null, config: {}, equippedTechniques: [],
    effectiveGrants: JSON.parse(JSON.stringify(MOST_RESTRICTIVE_GRANTS)),
  } as unknown as AgentDetail;
  render(<AccessPanel agent={agent} onUpdated={() => {}} manifestEditable manifestNote="" />);
  ['Access', 'What it may manage'].forEach((name) => fireEvent.click(screen.getByRole('button', { name: new RegExp(name) })));
  return screen.getByRole('switch', { name: /Automate Mac apps/ });
};

describe('the Automate Mac apps switch', () => {
  it('is off for an agent that holds only "*"', () => {
    expect(show(['*']).getAttribute('aria-checked')).toBe('false');
  });

  it('is on when AppleScript is named beside "*"', () => {
    expect(show(['*', 'applescript']).getAttribute('aria-checked')).toBe('true');
  });
});
