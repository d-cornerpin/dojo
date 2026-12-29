import { expect, it, vi } from 'vitest';
import { executeMicrosoftReadTool } from '../tools-read.js';

vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ get: () => ({ name: 'Kai' }) }) }) }));
vi.mock('../../google/accounts.js', () => ({ listGoogleAccounts: () => [] }));
vi.mock('../accounts.js', () => ({
  listMicrosoftAccounts: () => [],
  resolveMicrosoftAccountForRead: () => ({ account: { id: 'ms1', email: 'kai@example.org' }, labelAccount: false }),
}));
const mail = { id: 'm1', from: { emailAddress: { name: 'Pat', address: 'pat@example.org' } }, subject: 'Trip', receivedDateTime: '2026-01-05T10:00:00Z', bodyPreview: '', isRead: true };
vi.mock('../client.js', async (orig) => ({ ...(await orig<object>()), msGraphRead: async () => ({ ok: true, data: { value: [mail, mail] } }) }));

const search = (max_results: number) => executeMicrosoftReadTool('outlook_search', { query: 'trip', max_results }, 'kai', 'Kai');

it('outlook_search says its page was cut only when the page is full', async () => {
  expect(await search(2)).toContain('More may match: this list was cut at max_results=2');
  expect(await search(3)).not.toContain('More may match');
});
