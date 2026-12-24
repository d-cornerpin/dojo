// drive_list's short type: an Excel or PowerPoint file is a sheet or slides, not a doc.

import { describe, it, expect, vi } from 'vitest';

const office = 'application/vnd.openxmlformats-officedocument.';
const file = (id: string, mimeType: string) => ({ id, name: id, mimeType, modifiedTime: '2026-01-01T00:00:00Z' });
vi.mock('../client.js', () => ({
  googleRead: async () => ({ ok: true, data: { files: [
    file('xlsx', `${office}spreadsheetml.sheet`),
    file('pptx', `${office}presentationml.presentation`),
    file('docx', `${office}wordprocessingml.document`),
    file('gdoc', 'application/vnd.google-apps.document'),
  ] } }),
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForRead: () => ({ account: { id: 'acct', email: 'agent@example.com' }, labelAccount: false }),
}));

const { executeGoogleReadTool } = await import('../tools-read.js');

describe('drive_list short types', () => {
  it('labels each Office file by its own kind', async () => {
    const out = await executeGoogleReadTool('drive_list', {}, 'agent-1', 'Agent');
    expect(out).toContain('xlsx [sheet]');
    expect(out).toContain('pptx [slides]');
    expect(out).toContain('docx [doc]');
    expect(out).toContain('gdoc [doc]');
  });
});
