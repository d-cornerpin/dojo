// A question is changed or deleted by its position, so the change names the form version the position was read
// from: Google refuses it when somebody else moved the questions in between.
import { describe, it, expect, vi } from 'vitest';

const googleWrite = vi.fn(async (..._a: unknown[]) => ({ ok: true, data: {} }));
vi.mock('../client.js', () => ({
  googleRead: vi.fn(),
  googleWrite: (...a: unknown[]) => googleWrite(...a),
  googleSilentFetch: vi.fn(async (_method: string, url: string) => ({
    ok: true, data: { items: [{ itemId: 'i0' }, { itemId: 'i1' }], ...(url.includes('revisionId') ? { revisionId: 'rev-7' } : {}) },
  })),
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: () => ({ account: { id: 'acct', email: 'agent@example.com', connected: true, enabledServices: null } }),
}));

const { executeGoogleFormsTool } = await import('../tools-forms.js');

describe('a Forms change by position', () => {
  it.each([
    ['forms_delete_item', {}],
    ['forms_rename_question', { title: 't' }],
    ['forms_update_question', { kind: 'text', title: 't' }],
  ])('%s requires the version it looked at', async (tool, more) => {
    googleWrite.mockClear();
    await executeGoogleFormsTool(tool, { form_id: 'f1', item_id: 'i1', ...more }, 'agent-1', 'Agent');
    expect(googleWrite.mock.calls[0][2]).toMatchObject({ writeControl: { requiredRevisionId: 'rev-7' } });
  });
});
