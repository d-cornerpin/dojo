// A Word file on OneDrive is saved back onto the item that was read (not to its old name), and only while it is
// still the version that was read.
import { describe, it, expect, vi } from 'vitest';
import JSZip from 'jszip';

vi.mock('../auth.js', () => ({ getValidAccessTokenForAccount: vi.fn(async () => 'token') }));
vi.mock('../accounts.js', () => ({
  listMicrosoftAccounts: () => [{ id: 'agent-acct', kind: 'agent', email: 'agent@example.com', connected: true }],
}));
vi.mock('../activity-log.js', () => ({ logMicrosoftActivity: vi.fn() }));
vi.mock('../graph-fetch.js', () => ({ GRAPH_BASE: 'https://graph.test/v1.0', graphFetch: vi.fn() }));

import { graphFetch } from '../graph-fetch.js';
import { executeOfficeTool } from '../tools-office.js';

const DOC = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Helo there</w:t></w:r></w:p></w:body></w:document>';

describe('a file somebody else changed during the edit', () => {
  it('is not overwritten, and the agent is told', async () => {
    const docx = await new JSZip().file('word/document.xml', DOC).generateAsync({ type: 'nodebuffer' });
    const saves: Array<{ url: string; ifMatch?: string }> = [];
    vi.mocked(graphFetch).mockImplementation((async (_agent: unknown, url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        saves.push({ url, ifMatch: (init.headers as Record<string, string>)['If-Match'] });
        return new Response('', { status: 412 });
      }
      if (url.endsWith('/content')) return new Response(new Uint8Array(docx));
      return new Response(JSON.stringify({ name: 'Notes.docx', eTag: 'v1' }));
    }) as never);

    const out = await executeOfficeTool('office_replace_in_word_document', { file_id: 'file-1', find: 'Helo', replace: 'Hello' }, 'agent-main', 'Main');
    expect(saves).toEqual([{ url: 'https://graph.microsoft.com/v1.0/me/drive/items/file-1/content', ifMatch: 'v1' }]);
    expect(out).toMatch(/^Error.*changed by someone else.*nothing was saved/);
  });
});
