// A dashboard save built on a contact an agent has written since is refused, however close the two writes.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());

import '../../db/migrations.js';
import { contactsRouter } from '../../gateway/routes/contacts.js';
import { createContact, updateContact, getContactById } from '../store.js';

beforeEach(async () => { await w.freshWorld(); });

describe('a contact save', () => {
  it('does not put old notes over a note added a moment ago', async () => {
    const { id } = createContact({ displayName: 'Pat' }, null);
    const seen = updateContact(id, { notes: 'likes tea' }, 'append', 'agent-1')!.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    updateContact(id, { notes: 'moved house' }, 'append', 'agent-1');
    const res = await contactsRouter.request(`/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json', 'If-Match': seen },
      body: JSON.stringify({ notes: 'likes tea' }),
    });
    expect(res.status).toBe(409);
    expect(getContactById(id)!.notes).toContain('moved house');
  });
});
