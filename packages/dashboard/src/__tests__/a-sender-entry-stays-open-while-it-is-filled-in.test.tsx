// An iMessage entry that is open only because Project Only lacks a description stays open while that
// description is typed: the field must not vanish on the first letter.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const STORED = JSON.stringify([
  { address: 'a@x.test', name: 'A', is_primary: true, sharing_level: 'open_book' },
  { address: 'b@x.test', name: 'B', is_primary: false, sharing_level: 'project_only' },
]);

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const ok = (value: string) => ({ ok: true, data: { key: 'k', value } });
  return {
    ...actual,
    getSetting: vi.fn(async (k: string) => (k === 'imessage_approved_senders' ? ok(STORED) : ok('true'))),
    request: vi.fn(async () => ({ ok: true, data: {} })),
  };
});

import { IMBridgeSettings } from '../components/settings/IMBridgeSettings';

describe('an entry that needs a description', () => {
  it('keeps its field and the whole text while it is typed', async () => {
    render(<IMBridgeSettings />);
    const field = await screen.findByLabelText('Who they are');
    fireEvent.change(field, { target: { value: 'k' } });
    fireEvent.change(screen.getByLabelText('Who they are'), { target: { value: 'kitchen remodel' } });
    expect((screen.getByLabelText('Who they are') as HTMLInputElement).value).toBe('kitchen remodel');
  });
});
