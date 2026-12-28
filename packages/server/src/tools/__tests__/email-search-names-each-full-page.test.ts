import { expect, it, vi } from 'vitest';
import { unifiedHandlers } from '../../agent/tools/provider/unified.js';

const found = vi.hoisted(() => ({ gmail: {} as Record<string, unknown>, outlook: [] as unknown[] }));
vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ get: () => ({ name: 'Kai' }) }) }) }));
vi.mock('../../google/accounts.js', () => ({ listGoogleAccounts: (kind: string) => kind === 'agent'
  ? [{ id: 'g1', email: 'kai@example.org', connected: true, enabledServices: ['gmail'] }] : [] }));
vi.mock('../../microsoft/accounts.js', () => ({ listMicrosoftAccounts: (kind: string) => kind === 'user'
  ? [{ id: 'ms1', email: 'home@example.org', connected: true, enabledServices: ['outlook'] }] : [] }));
vi.mock('../../google/tools-read.js', () => ({ searchMailForAccount: async () => ({ ok: true, unfetched: [], ...found.gmail }) }));
vi.mock('../../microsoft/tools-read.js', () => ({ searchMailForAccountMs: async () => ({ ok: true, items: found.outlook }) }));
const mail = (n: number, daysOld = 1) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, from: 'Pat', subject: 'Trip', dateDisplay: 'then', dateSortMs: Date.now() - daysOld * 86400000, snippet: '' }));

it.each([
  ['Gmail with a next page, Outlook under the limit', { items: mail(2), nextPageToken: 'n' }, mail(1), '[agent Gmail]'],
  ['Gmail with a short page and a next one', { items: mail(1), unfetched: ['x'], nextPageToken: 'n' }, [], '[agent Gmail]'],
  ['Gmail full with nothing after it', { items: mail(2) }, [], null],
  ['both', { items: mail(2), nextPageToken: 'n' }, mail(2), '[agent Gmail], [owner Outlook]'],
  ['Outlook full before the date filter empties it', { items: [] }, mail(2, 90), '[owner Outlook]'],
  ['Outlook full beside a Gmail that fails', { ok: false, error: 'HTTP 503' }, mail(2), '[owner Outlook]'],
])('email_search names the mailboxes that hold more, once: %s', async (_name, gmail, outlook, named) => {
  Object.assign(found, { gmail, outlook });
  const { content } = await unifiedHandlers.email_search({ args: { query: 'trip', limit: 2 }, agentId: 'kai' } as never);
  const lines = content.split('\n').filter((line) => line.startsWith('More may match'));
  expect(lines).toEqual(named ? [expect.stringMatching(/at most 2 per mailbox.*narrow.*sender.*higher limit/)] : []);
  if (named) expect(lines[0]).toContain(`in ${named}:`);
  if (named?.includes('Outlook')) expect(content).not.toMatch(/No matching email|Empty in this window:.*Outlook/);
  if ('error' in gmail) expect(content).toContain('HTTP 503');
  if ('unfetched' in gmail) expect(content).toContain('1 of 2 matching messages could not be read');
  if (named && content.includes('ID: ')) expect(content.indexOf(lines[0])).toBeLessThan(content.indexOf('ID: '));
  if (outlook[0] && !content.includes('ID: ')) expect(content).toContain('No match among the messages read.');
});
