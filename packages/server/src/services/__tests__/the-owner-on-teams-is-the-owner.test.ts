// Who is stamped the owner on Teams: a direct message whose Graph user id and tenant match the owner's connected
// account; an approved colleague's is stored as a known contact's.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as w from './mail-world.js';
import { chat, serveTeams } from './teams-world.js';
import { updateMicrosoftAccount } from '../../microsoft/accounts.js';
vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../microsoft/client.js', async () => (await import('./mail-world.js')).graphClientModule());
vi.mock('../../microsoft/accounts.js', async (orig) => ({ ...(await orig<typeof import('../../microsoft/accounts.js')>()), getPrimaryMicrosoftAccount: () => ({ id: 'acct-1' }) }));
vi.mock('../../microsoft/auth.js', async (orig) => ({ ...(await orig<typeof import('../../microsoft/auth.js')>()), isMicrosoftEnabled: () => true, isMicrosoftConnected: () => true, getEnabledMsServices: () => ({ teams: true }) }));
import '../../db/migrations.js';
import { startTeamsWatcher, stopTeamsWatcher } from '../teams-watcher.js';
const setConfig = (key: string, value: string) => w.world.db!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
const soon = () => new Date(Date.now() + 1000).toISOString();
async function onePoll(): Promise<void> { startTeamsWatcher(); await vi.advanceTimersByTimeAsync(16_000); stopTeamsWatcher(); }
const relationOf = (externalId: string): string | undefined => {
  const row = w.world.db!.prepare('SELECT inbound_meta FROM messages WHERE external_message_id = ?').get(externalId) as { inbound_meta: string | null };
  return (JSON.parse(row.inbound_meta ?? '{}') as { relation?: string }).relation;
};
beforeEach(async () => {
  await w.freshWorld();
  serveTeams();
  await w.addMailbox('outlook', 'user', 'owner@example.com', 'acct-owner', null, false);
  updateMicrosoftAccount('acct-owner', { graphUserId: 'u-owner@example.com', tenantId: 'tenant-1' });
  setConfig('teams_approved_senders', JSON.stringify([{ address: 'colleague@example.com', name: 'Colleague' }]));
  vi.useFakeTimers();
});
afterEach(() => { stopTeamsWatcher(); vi.useRealTimers(); });

describe('the owner on Teams is the owner', () => {
  it("a direct message from the owner's connected mailbox address is stored as the owner's", async () => {
    chat.messages = [{ id: 'tm-owner', email: 'owner@example.com', text: 'Turn the texts off for tonight.', at: soon() }];
    await onePoll();
    expect(relationOf('tm-owner')).toBe('owner');
  });

  it("a direct message showing the owner's email but from another tenant is not stored as the owner's", async () => {
    chat.messages = [{ id: 'tm-other-tenant', email: 'owner@example.com', text: 'Turn the texts off for tonight.', at: soon(), tenant: 'tenant-2' }];
    await onePoll();
    expect(relationOf('tm-other-tenant')).not.toBe('owner');
  });

  it("a direct message from an approved colleague is stored as a known contact's", async () => {
    chat.messages = [{ id: 'tm-colleague', email: 'colleague@example.com', text: 'Can you send the plan?', at: soon() }];
    await onePoll();
    expect(relationOf('tm-colleague')).toBe('known_contact');
  });

  // What keeps the disconnected account out: the owner check reads only connected accounts, and listMicrosoftAccounts returns disconnected ones too.
  it("the owner's direct message is not stored as the owner's when his account is disconnected", async () => {
    updateMicrosoftAccount('acct-owner', { connected: false });
    chat.messages = [{ id: 'tm-owner-disconnected', email: 'owner@example.com', text: 'Turn the texts off for tonight.', at: soon() }];
    await onePoll();
    expect(relationOf('tm-owner-disconnected')).not.toBe('owner');
  });
});
