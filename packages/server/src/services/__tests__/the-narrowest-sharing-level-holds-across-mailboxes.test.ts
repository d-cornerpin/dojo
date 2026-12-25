// A person listed on two mailboxes with different sharing levels gets the narrower one, whichever list comes first.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from './mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());

import '../../db/migrations.js';
import { sharingFor } from '../channel-safe-senders.js';

const list = (key: string, level: string): void => {
  w.world.db!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)')
    .run(key, JSON.stringify([{ address: 'pat@example.com', name: 'Pat', is_primary: false, sharing_level: level }]));
};

beforeEach(async () => {
  await w.freshWorld();
  await w.addMailbox('gmail', 'agent', 'agent@example.com', 'g1');
  await w.addMailbox('outlook', 'agent', 'agent@example.org', 'o1');
});

describe('one person on two mailbox lists', () => {
  it.each([['open_book', 'project_only'], ['project_only', 'open_book']])('Gmail %s and Outlook %s: Project Only holds', (gmail, outlook) => {
    list('gmail_approved_senders_g1', gmail);
    list('outlook_approved_senders_o1', outlook);
    expect(sharingFor('email', 'pat@example.com')?.sharing_level).toBe('project_only');
  });
});
