// When a Forms edit cannot look up the form's items, the agent gets Google's error and not "item not
// found", and the lookup answers to the agent's stop.

import { describe, it, expect, vi } from 'vitest';

const googleSilentFetch = vi.fn(async (..._a: unknown[]) => ({ ok: false, data: null, error: 'The caller does not have permission' }));
vi.mock('../client.js', () => ({
  googleRead: vi.fn(),
  googleWrite: vi.fn(),
  googleSilentFetch: (...a: unknown[]) => googleSilentFetch(...a),
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: () => ({ account: { id: 'acct', email: 'agent@example.com', connected: true, enabledServices: null } }),
}));

const { executeGoogleFormsTool } = await import('../tools-forms.js');

describe('a failed Forms item lookup', () => {
  it.each([
    ['forms_delete_item', { form_id: 'f1', item_id: 'i1' }],
    ['forms_rename_question', { form_id: 'f1', item_id: 'i1', title: 't' }],
    ['forms_add_date_question', { form_id: 'f1', title: 't' }],
  ])('%s reports the error and passes the agent for Stop', async (tool, args) => {
    googleSilentFetch.mockClear();
    const out = await executeGoogleFormsTool(tool, args, 'agent-1', 'Agent');
    expect(out).toContain('does not have permission');
    expect(out).not.toContain('not found');
    expect(googleSilentFetch.mock.calls[0][5]).toBe('agent-1');
  });
});
