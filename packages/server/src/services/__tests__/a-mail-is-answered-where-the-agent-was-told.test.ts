// The automatic answer to a mail goes where its Reply-To says: the notice names that address and the reply is addressed
// (and its approval judged) there, not at the sender.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from './mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../google/client.js', async () => (await import('./mail-world.js')).googleClientModule());
vi.mock('../../microsoft/client.js', async () => (await import('./mail-world.js')).graphClientModule());

import '../../db/migrations.js';
import { replyAddressFor } from '../../agent/v2/channel-sender.js';

beforeEach(() => w.freshWorld());

const LIST = 'parents@lists.example.com';
const mail = (id: string, replyTo?: string) => ({ id, from: 'Patron <patron@example.com>', subject: id, snippet: 'hi', to: 'agent.box@example.com', replyTo });

async function arrives(p: w.Provider, replyTo?: string): Promise<{ notice: string; answersTo: string | null | undefined }> {
  await w.addMailbox(p, 'agent', 'agent.box@example.com', 'agent');
  w.approve(p, 'agent', 'patron@example.com');
  w.inboxHolds(p, [mail('m1', replyTo)]);
  await w.poll(p);
  const [row] = w.rows('SELECT content, inbound_meta AS meta FROM messages WHERE external_message_id = ?', 'm1');
  return { notice: String(row.content), answersTo: replyAddressFor(JSON.parse(String(row.meta)))?.to };
}

describe.each(['gmail', 'outlook'] as const)('%s: a mail with a Reply-To', (p) => {
  it('is told and answered at that address', async () => {
    const got = await arrives(p, LIST);
    expect(got.notice).toContain(`is sent to ${LIST} by email`);
    expect(got.answersTo).toBe(LIST);
  });

  it('that names the sender reads like any other', async () => {
    const got = await arrives(p, 'patron@example.com');
    expect(got.notice).toContain('is sent to patron@example.com by email, so write it to them');
    expect(got.answersTo).toBe('patron@example.com');
  });
});
