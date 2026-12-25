// Clearing a contact's notes, preferred name, company or role in the dashboard clears it; a field left out stays.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());

import '../../db/migrations.js';
import { contactsRouter } from '../routes/contacts.js';
import { createContact, getContactById } from '../../contacts/store.js';

beforeEach(async () => { await w.freshWorld(); });

describe('a contact edit', () => {
  it('clears what was emptied and keeps what was not sent', async () => {
    const { id } = createContact({ displayName: 'Pat', preferredName: 'P', company: 'Acme', role: 'Cook', notes: 'private' }, null);
    const res = await contactsRouter.request(`/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ display_name: 'Pat', preferred_name: null, company: null, notes: null }),
    });
    expect(res.status).toBe(200);
    expect(getContactById(id)).toMatchObject({ displayName: 'Pat', preferredName: null, company: null, role: 'Cook', notes: null });
  });
});
