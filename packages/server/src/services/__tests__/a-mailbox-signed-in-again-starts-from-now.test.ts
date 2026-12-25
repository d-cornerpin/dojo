// Disconnecting a mailbox forgets its place: the mailbox signed in next starts from now, and the mail of the gap stays unannounced.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from './mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../google/client.js', async () => (await import('./mail-world.js')).googleClientModule());
vi.mock('../../microsoft/client.js', async () => (await import('./mail-world.js')).graphClientModule());

import '../../db/migrations.js';
import { googleRouter } from '../../gateway/routes/google.js';
import { updateGoogleAccount } from '../../google/accounts.js';
import { microsoftRouter } from '../../gateway/routes/microsoft.js';
import { updateMicrosoftAccount } from '../../microsoft/accounts.js';

beforeEach(() => w.freshWorld());

const WEEK = 7 * 24 * 3_600_000;
const back = { email: 'next.box@example.com', connected: true, enabled: true, enabledServices: JSON.stringify({ gmail: true, outlook: true }) };

describe.each([['gmail', googleRouter, updateGoogleAccount], ['outlook', microsoftRouter, updateMicrosoftAccount]] as const)('%s signed in again', (p, router, update) => {
  it.each(['accountId=agent', 'slot=agent'])('after Disconnect (%s) does not replay the mail that came in between', async (which) => {
    await w.addMailbox(p, 'agent', 'agent.box@example.com', 'agent', 3 * WEEK);
    update('agent', { connected: false });   // the login ended weeks ago, so the saved place stood still
    w.inboxHolds(p, [{ id: 'gap', from: 'Patron <patron@example.com>', subject: 'gap', snippet: 'hi', to: 'next.box@example.com', at: Date.now() - WEEK }]);
    await w.poll(p);
    expect((await router.request(`/disconnect?${which}`, { method: 'POST' })).status).toBe(200);
    update('agent', back);   // signed in again before any poll
    await w.poll(p, 2);
    expect(w.rows('SELECT id FROM messages WHERE external_message_id = ?', 'gap')).toEqual([]);
  });
});
