// At start, two cards of one name with one number written two ways become the older card, and nothing on either is lost.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());

import '../../db/migrations.js';
import { joinDoubledContacts } from '../join-doubled.js';
import { allContacts, createContact } from '../store.js';

beforeEach(async () => { await w.freshWorld(); });

describe('doubled contacts', () => {
  it('are joined once, with the notes of both', () => {
    const first = createContact({ displayName: 'Pat Example', phones: ['+12025550110'], company: 'Acme', notes: 'likes tea' }, null);
    createContact({ displayName: 'pat example', imessageHandles: ['(202) 555-0110'], emails: ['pat@example.com'], company: 'Bakery', role: 'Cook', notes: 'allergic to nuts' }, null);
    expect(joinDoubledContacts()).toBe(1);
    const [card, ...rest] = allContacts();
    expect(rest).toEqual([]);
    expect(card).toMatchObject({ id: first.id, displayName: 'Pat Example', emails: ['pat@example.com'], company: 'Acme', role: 'Cook' });
    for (const words of ['likes tea', 'allergic to nuts', 'Bakery']) expect(card.notes).toContain(words);
    expect(joinDoubledContacts()).toBe(0);
    expect(allContacts()).toEqual([card]);
  });

  it('keep the name that is not on the joined card in its notes', () => {
    createContact({ displayName: 'Pat Example', preferredName: 'Pat', phones: ['+12025550110'] }, null);
    createContact({ displayName: 'Patricia Example', preferredName: 'Pat', phones: ['2025550110'] }, null);
    joinDoubledContacts();
    expect(allContacts()).toMatchObject([{ displayName: 'Pat Example', preferredName: 'Pat', notes: 'Also called: Patricia Example' }]);
  });

  it('a card named only by its number joins the one with the name', () => {
    createContact({ displayName: '2025550110', phones: ['2025550110'] }, null);
    createContact({ displayName: 'Pat Example', phones: ['+12025550110'] }, null);
    joinDoubledContacts();
    expect(allContacts().map((c) => c.displayName)).toEqual(['Pat Example']);
  });

  it.each([
    ['two names on one number', 'Pat Example', '(202) 555-0110', 'Sam Example', '+12025550110'],
    ['one name on two numbers', 'Pat Example', '+12025550110', 'Pat Example', '+12025550111'],
  ])('%s stay two', (_case, nameA, numberA, nameB, numberB) => {
    createContact({ displayName: nameA, phones: [numberA] }, null);
    createContact({ displayName: nameB, phones: [numberB] }, null);
    expect(joinDoubledContacts()).toBe(0);
    expect(allContacts()).toHaveLength(2);
  });
});
