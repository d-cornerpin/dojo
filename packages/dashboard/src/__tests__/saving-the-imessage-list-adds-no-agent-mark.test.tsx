// A contact saved without an agent mark is still without one after the page saves the list: the server then
// reads its description, which a written "false" would overrule.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { act } from 'react';

const { setSetting } = vi.hoisted(() => ({ setSetting: vi.fn(async (..._args: unknown[]) => ({ ok: true, data: {} })) }));

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stored = JSON.stringify([
    { address: 'a@example.com', name: 'A', is_primary: true, sharing_level: 'open_book' },
    { address: 'b@example.com', name: 'B', is_primary: false, sharing_level: 'cautious', description: "a friend's AI agent" },
  ]);
  return {
    ...actual,
    getSetting: vi.fn(async (k: string) => ({ ok: true, data: { key: k, value: k === 'imessage_approved_senders' ? stored : 'true' } })),
    setSetting,
    request: vi.fn(async () => ({ ok: true, data: {} })),
  };
});

import { IMBridgeSettings } from '../components/settings/IMBridgeSettings';

describe('saving the iMessage list', () => {
  it('leaves an unmarked contact unmarked', async () => {
    const save = { current: async () => false };
    render(<IMBridgeSettings saveRef={save} />);
    await screen.findByText('B');
    await act(async () => { await save.current(); });
    await waitFor(() => expect(setSetting).toHaveBeenCalled());
    const list = setSetting.mock.calls.find((c) => c[0] === 'imessage_approved_senders')![1] as string;
    expect(JSON.parse(list)[1]).not.toHaveProperty('is_agent');
  });
});
