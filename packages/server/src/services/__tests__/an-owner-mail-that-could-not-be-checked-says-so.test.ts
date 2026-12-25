// The provider confirmed the owner's mail but the read that rules out a meeting failed: the mail says the check failed,
// never that it is a stranger's in silence.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from './mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../google/client.js', async () => (await import('./mail-world.js')).googleClientModule());
vi.mock('../../microsoft/client.js', async () => (await import('./mail-world.js')).graphClientModule());

import '../../db/migrations.js';

beforeEach(() => w.freshWorld());

const OWNER = 'owner@example.com';
const PASS = 'mx.google.com; dkim=pass header.i=@example.com; dmarc=pass header.from=example.com';

describe('an owner mail whose meeting check cannot be read', () => {
  it('is told as not confirmed because the check failed', async () => {
    await w.addMailbox('gmail', 'user', OWNER, 'owners', null, false);
    await w.addMailbox('gmail', 'agent', 'agent.box@example.com', 'agent');
    w.inboxHolds('gmail', [{ id: 'job', from: OWNER, subject: 'a job', snippet: 'please do it', to: 'agent.box@example.com', headers: [{ name: 'Authentication-Results', value: PASS }, { name: 'Message-ID', value: '<job@example.com>' }] }]);
    const served = w.googleRead.getMockImplementation()!;
    w.googleRead.mockImplementation(async (url: string) => (url.includes('format=full') ? { ok: false, error: 'network' } : served(url)));
    await w.poll('gmail');
    const [row] = w.rows('SELECT content FROM messages WHERE external_message_id = ?', 'job');
    expect(row.content).toContain("check could not confirm that it really came from them");
  });
});
