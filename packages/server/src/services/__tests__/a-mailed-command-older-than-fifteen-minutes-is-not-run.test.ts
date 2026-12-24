// A command the owner mailed is run only while it is fresh, by the same age rule as a text: one that waited
// while the Mac was off is answered with the reason and stops nothing.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from './mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../google/client.js', async () => (await import('./mail-world.js')).googleClientModule());
vi.mock('../../microsoft/client.js', async () => (await import('./mail-world.js')).graphClientModule());

// Loaded at file level, so no case pays for the load.
import '../../db/migrations.js';
import '../gmail-watcher.js';
import '../imessage-commands.js';

const MINUTE = 60_000;

beforeEach(async () => {
  await w.freshWorld();
  await w.addMailbox('gmail', 'user', 'owner@example.com', 'acct-owner', null, false);
  await w.addMailbox('gmail', 'agent', 'agent.box@example.com', 'agent', 6 * 3600_000);
});

/** The notice the agent is shown for a `status` mail the owner sent `ageMs` ago. */
async function noticeOfStatusMail(ageMs: number): Promise<string> {
  w.inboxHolds('gmail', [{
    id: 'c-1', from: 'Owner <owner@example.com>', subject: 'Command', snippet: 'status', to: 'agent.box@example.com', at: Date.now() - ageMs, body: 'status',
    headers: [{ name: 'Message-ID', value: '<c-1@example.com>' }, { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass (p=NONE) header.from=example.com' }],
  }]);
  await w.poll('gmail');
  return w.rows(`SELECT content FROM messages WHERE external_message_id = 'c-1'`)[0].content as string;
}

describe('a mailed command and its age', () => {
  it('twenty minutes old: not run, and the agent is told why', async () => {
    const notice = await noticeOfStatusMail(20 * MINUTE);
    expect(notice).toContain('more than 15 minutes ago, so it was not run');
    expect(notice).not.toContain('Status report');
  });

  it('two minutes old: run', async () => {
    expect(await noticeOfStatusMail(2 * MINUTE)).toContain('Status report');
  });
});
