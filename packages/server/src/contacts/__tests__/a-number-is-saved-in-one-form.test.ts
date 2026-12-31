// A phone number is saved as + and its digits wherever it comes in; one with no country code gets the owner's country,
// and one that is no number there stays as typed.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());

import '../../db/migrations.js';
import { configRouter } from '../../gateway/routes/config.js';
import { contactsRouter } from '../../gateway/routes/contacts.js';
import { rewriteSavedLists } from '../../services/saved-number.js';
import { joinDoubledContacts } from '../join-doubled.js';
import { executeContactRemember, executeContactSearch } from '../tools.js';

const put = (key: string, list: unknown[]): unknown => w.world.db!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, JSON.stringify(list));
const person = (address: string, name = address): Record<string, unknown> => ({ address, name, is_primary: false, sharing_level: 'cautious' });
const ownerIs = (address: string): unknown => put('imessage_approved_senders', [{ ...person(address, 'Owner'), is_primary: true }]);
const send = (router: { request: typeof configRouter.request }, path: string, method: string, body: unknown): Promise<{ data: Record<string, unknown> }> =>
  Promise.resolve(router.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).then((r) => r.json());
const card = (): Record<string, unknown> => w.rows('SELECT phones, updated_at FROM contacts')[0];

beforeEach(async () => { await w.freshWorld(); });

describe('a phone number that is saved', () => {
  it.each([
    ['+12025550198', '(202) 555-0110', '+12025550110'],
    ['+12025550198', '1 202 555 0110', '+12025550110'],
    ['+12025550198', '+44 7700 900123', '+447700900123'],
    ['+12025550198', '07700 900123', '07700 900123'],
    ['+12025550198', '020 7946 0123', '020 7946 0123'],
    ['+12025550198', '72975', '72975'],
    ['+447700900198', '07700 900123', '+447700900123'],
    ['owner@example.com', '(202) 555-0110', '(202) 555-0110'],
  ])('with the owner at %s, %s is saved as %s', async (owner, typed, saved) => {
    ownerIs(owner);
    expect((await send(contactsRouter, '/', 'POST', { display_name: 'Pat Example', phones: [typed] })).data.phones).toEqual([saved]);
    const list = await send(configRouter, '/settings/twilio_sms_approved_senders', 'PUT', { value: JSON.stringify([person(typed)]), base: null });
    expect(JSON.parse(String(list.data.value))).toEqual([person(saved)]);
  });

  it('is found by a search however it is typed', () => {
    ownerIs('+12025550198');
    executeContactRemember('a1', { display_name: 'Pat Example', phones: ['(202) 555-0110'] });
    for (const typed of ['(202) 555-0110', '+1 202-555-0110', '555-0110']) expect(executeContactSearch({ query: typed })).toContain('Pat Example');
    expect(executeContactSearch({ query: '(202) 555-0111' })).toContain('No contacts found');
  });

  it('is brought to that form at start when an older Dojo saved it, and the contact does not count as changed', () => {
    executeContactRemember('a1', { display_name: 'Pat Example', phones: ['(202) 555-0110'] });
    const before = card();
    ownerIs('+1 (202) 555-0198');
    put('twilio_voice_approved_callers', [person('202.555.0110', 'Pat Example')]);
    rewriteSavedLists();
    joinDoubledContacts();
    expect(card()).toEqual({ ...before, phones: '["+12025550110"]' });
    expect(w.rows("SELECT value FROM config WHERE key = 'twilio_voice_approved_callers'")[0].value).toContain('"+12025550110"');
  });
});
