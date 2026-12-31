// A contact the owner deleted does not come back while its address stays on an approved list; a newly approved person
// still gets a contact.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());

import '../../db/migrations.js';
import { configRouter } from '../../gateway/routes/config.js';
import { contactsRouter } from '../../gateway/routes/contacts.js';
import { appendMailSafeSender, setMailListAside, takeMailListBack } from '../../services/channel-safe-senders.js';
import { allContacts } from '../store.js';

const KEY = 'twilio_sms_approved_senders';
const pat = { address: '(202) 555-0110', name: 'Pat Example', is_primary: false, sharing_level: 'cautious' as const };
const sam = { ...pat, address: '+12025550111', name: 'Sam Example' };
const names = (): string[] => allContacts().map((c) => c.displayName);
const save = async (list: unknown[]): Promise<void> => {
  const base = w.rows('SELECT value FROM config WHERE key = ?', KEY)[0]?.value ?? null;
  const res = await configRouter.request(`/settings/${KEY}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: JSON.stringify(list), base }) });
  expect(res.status).toBe(200);
};
const deleteFirst = async (): Promise<unknown> => contactsRouter.request(`/${allContacts()[0].id}`, { method: 'DELETE' });

beforeEach(async () => { await w.freshWorld(); });

describe('a deleted contact', () => {
  it('stays deleted when the list it is on is saved again, and a new person on the list gets a contact', async () => {
    await save([pat]);
    expect(names()).toEqual(['Pat Example']);
    await deleteFirst();
    await save([{ ...pat, name: 'Patricia Example', address: '+12025550110' }, sam]);
    expect(names()).toEqual(['Sam Example']);
  });

  it('stays deleted when its mailbox is signed out and in again', async () => {
    appendMailSafeSender('gmail', 'one', { ...pat, address: 'pat@example.com' });
    await deleteFirst();
    setMailListAside('gmail', 'one', 'owner@example.com');
    takeMailListBack('gmail', 'two', 'owner@example.com');
    expect(names()).toEqual([]);
  });
});
