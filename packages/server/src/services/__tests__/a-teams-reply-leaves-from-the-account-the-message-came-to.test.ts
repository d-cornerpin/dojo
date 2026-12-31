// With two Microsoft accounts connected for the agent, the engine's Teams reply leaves from the one the message
// came to.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as w from './mail-world.js';
import { chat, serveTeams } from './teams-world.js';

const msGraphWrite = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ ok: true, data: { id: 'sent-1' } })));
vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../microsoft/client.js', async (orig) => ({ ...(await orig<object>()), ...(await import('./mail-world.js')).graphClientModule(), msGraphWrite }));
vi.mock('../../microsoft/auth.js', async (orig) => ({ ...(await orig<typeof import('../../microsoft/auth.js')>()), isMicrosoftEnabled: () => true, isMicrosoftConnected: () => true, getEnabledMsServices: () => ({ teams: true }) }));
import '../../db/migrations.js';
import { startTeamsWatcher, stopTeamsWatcher } from '../teams-watcher.js';
import { deliverDueReplies, replyAddressFor } from '../../agent/v2/channel-sender.js';
import { queueReply } from '../../agent/v2/deliveries.js';

beforeEach(async () => {
  await w.freshWorld();
  serveTeams();
  msGraphWrite.mockClear();
  await w.addMailbox('outlook', 'agent', 'desk@example.com', 'acct-desk', null, false);
  await w.addMailbox('outlook', 'agent', 'second@example.com', 'acct-second', null, false);
  w.world.db!.prepare("UPDATE microsoft_accounts SET send_email = 1, enabled_services = '{\"outlook\":true,\"teams\":true}'").run();
  w.world.db!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'primary')").run();
  w.world.db!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('teams_approved_senders', ?)").run(JSON.stringify([{ address: 'colleague@example.com', name: 'Colleague' }]));
  vi.useFakeTimers();
});
afterEach(() => { stopTeamsWatcher(); vi.useRealTimers(); });

describe("a Teams reply with two of the agent's accounts connected", () => {
  it('goes out from the account the message came to', async () => {
    chat.messages = [{ id: 'tm-1', email: 'colleague@example.com', text: 'Can you send the plan?', at: new Date(Date.now() + 1000).toISOString() }];
    startTeamsWatcher();
    await vi.advanceTimersByTimeAsync(16_000);
    stopTeamsWatcher();
    vi.useRealTimers();
    const row = w.rows("SELECT inbound_meta FROM messages WHERE external_message_id = 'tm-1'")[0];
    const address = replyAddressFor(JSON.parse(row.inbound_meta as string))!;
    queueReply({ agentId: 'primary', turnNumber: 1, root: null, text: 'Here is the plan.', address });
    await deliverDueReplies(Date.now() + 1000);
    expect(w.rows("SELECT outcome, detail FROM deliveries WHERE channel = 'teams'")).toEqual([{ outcome: 'delivered', detail: null }]);
    expect(msGraphWrite).toHaveBeenCalledTimes(1);
    expect(msGraphWrite.mock.calls[0]).toContain('acct-desk');
  });
});
