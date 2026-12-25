// Mail that was in the inbox when watching was switched on is never taken up, although the watcher looks back
// fifteen minutes; mail arriving after the switch is.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from './mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../google/client.js', async () => (await import('./mail-world.js')).googleClientModule());
vi.mock('../../microsoft/client.js', async () => (await import('./mail-world.js')).graphClientModule());

import '../../db/migrations.js';
import { markGmailWatchBaselineNow } from '../gmail-watcher.js';
import { markOutlookWatchBaselineNow } from '../outlook-watcher.js';

const mail = (id: string) => ({ id, from: 'Patron <patron@example.com>', subject: id, snippet: 'hi', to: 'agent.box@example.com' });
const stored = (id: string) => w.rows('SELECT id FROM messages WHERE external_message_id = ?', id).length;

beforeEach(() => w.freshWorld());

describe('mail watching switched on', () => {
  it.each([['gmail', markGmailWatchBaselineNow], ['outlook', markOutlookWatchBaselineNow]] as const)('%s: announces only what arrives after it', async (p, switchOn) => {
    await w.addMailbox(p, 'agent', 'agent.box@example.com', 'agent', null);
    w.inboxHolds(p, [mail('before')]);
    switchOn('agent');
    await vi.waitFor(() => expect(w.rows('SELECT value FROM config WHERE key = ?', `${p}_last_checked_at`)[0]?.value).toBeTruthy());
    w.inboxHolds(p, [mail('before'), mail('after')]);
    await w.poll(p);
    expect([stored('before'), stored('after')]).toEqual([0, 1]);
  });
});
