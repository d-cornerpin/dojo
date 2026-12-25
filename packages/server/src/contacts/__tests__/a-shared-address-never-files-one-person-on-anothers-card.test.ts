// When an address points at one person's card and the name given has a card of its own, contact_remember
// saves nothing and asks for contact_id. Fake people only.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current! }));

import { contactsHandlers } from '../../agent/tools/cat/contacts.js';

const remember = (args: Record<string, unknown>) =>
  contactsHandlers.contact_remember!({ agentId: 'ag', args } as never) as Promise<{ content: string; isError: boolean }>;
const rows = () => mockDb.current!.prepare('SELECT * FROM contacts ORDER BY display_name').all() as Array<Record<string, string | null>>;
const HOME = 'household@example.com';

beforeEach(async () => {
  mockDb.current = new Database(':memory:');
  mockDb.current.exec("CREATE TABLE contacts (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, preferred_name TEXT, emails TEXT NOT NULL DEFAULT '[]', phones TEXT NOT NULL DEFAULT '[]', imessage_handles TEXT NOT NULL DEFAULT '[]', company TEXT, role TEXT, notes TEXT, tags TEXT NOT NULL DEFAULT '[]', created_by_agent_id TEXT, last_updated_by_agent_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))");
  await remember({ display_name: 'First Example', emails: [HOME] });
  await remember({ display_name: 'Second Example', emails: ['second@example.com'] });
});

describe('a shared address never files one person on another\'s card', () => {
  it('saves nothing and asks for contact_id', async () => {
    const before = rows();
    const out = await remember({ display_name: 'second example', emails: [HOME], phones: ['+12025550100'], notes: 'private' });
    expect(out.isError).toBe(true);
    expect(out.content).toContain('Nothing was saved');
    expect(out.content).toContain('contact_id');
    expect(out.content).toContain(`id=${before[0].id!.slice(0, 8)}`);
    expect(rows()).toEqual(before);
  });

  it('saves on the card that contact_id names', async () => {
    const id = rows()[1].id!;
    await remember({ contact_id: id, display_name: 'Second Example', emails: [HOME], notes: 'private' });
    expect(rows()[1].notes).toContain('private');
    expect(rows()[0].notes).toBeNull();
  });

  it('a blank address does not make a second card of a namesake', async () => {
    await remember({ display_name: 'Second Example', emails: [''], notes: 'likes tea' });
    expect(rows()).toHaveLength(2);
    expect(rows()[1].notes).toContain('likes tea');
  });

  it('two cards of one name and no address is an error, not a save', async () => {
    await remember({ display_name: 'Second Example', emails: ['other@example.com'] });
    const out = await remember({ display_name: 'Second Example', notes: 'x' });
    expect(out.isError).toBe(true);
  });
});
