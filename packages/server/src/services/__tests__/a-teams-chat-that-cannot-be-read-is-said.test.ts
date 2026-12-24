// A poll in which no chat could be read is a failed poll; a sender whose address cannot be looked up waits for the next one.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as w from './mail-world.js';
import { chat, serveTeams } from './teams-world.js';
vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../microsoft/client.js', async () => (await import('./mail-world.js')).graphClientModule());
vi.mock('../../microsoft/accounts.js', async (orig) => ({ ...(await orig<typeof import('../../microsoft/accounts.js')>()), getPrimaryMicrosoftAccount: () => ({ id: 'acct-1' }) }));
vi.mock('../../microsoft/auth.js', async (orig) => ({ ...(await orig<typeof import('../../microsoft/auth.js')>()), isMicrosoftEnabled: () => true, isMicrosoftConnected: () => true, getEnabledMsServices: () => ({ teams: true }) }));
import '../../db/migrations.js';
import { startTeamsWatcher, stopTeamsWatcher, getTeamsWatcherStatus } from '../teams-watcher.js';
beforeEach(async () => { await w.freshWorld(); serveTeams(); vi.useFakeTimers(); });
afterEach(() => { stopTeamsWatcher(); vi.useRealTimers(); });
const storedIds = () => (w.world.db!.prepare("SELECT external_message_id AS id FROM messages WHERE channel = 'teams' ORDER BY seq").all() as Array<{ id: string }>).map((r) => r.id);
/** `n` messages from `email`, one second apart, all newer than a watcher started now. */
const burst = (n: number, email = 'colleague@example.com') => Array.from({ length: n }, (_, i) => ({ id: `tm-${i}`, email, text: `line ${i}`, at: new Date(Date.now() + 1000 * (i + 1)).toISOString() }));

const known = () => ({ lastPollOk: getTeamsWatcherStatus().lastPollOk, stored: storedIds() });

describe('a Teams chat that cannot be read', () => {
  it('fails the poll when no chat could be read, and is read once it can be', async () => {
    startTeamsWatcher();
    chat.messages = burst(1);
    chat.messagesFail = true;
    await vi.advanceTimersByTimeAsync(16_000);
    expect(known()).toEqual({ lastPollOk: false, stored: [] });
    chat.messagesFail = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(known()).toEqual({ lastPollOk: true, stored: ['tm-0'] });
  });

  it('keeps its place when the member list cannot be read, so the sender is not stored as unknown', async () => {
    startTeamsWatcher();
    chat.messages = burst(1);
    chat.membersFail = true;
    await vi.advanceTimersByTimeAsync(16_000);
    expect(storedIds()).toEqual([]);
    chat.membersFail = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(storedIds()).toEqual(['tm-0']);
    expect((w.world.db!.prepare("SELECT sender_id AS s FROM messages WHERE external_message_id = 'tm-0'").get() as { s: string }).s).toBe('colleague@example.com');
  });

  it('looks up a member who joined after the first read', async () => {
    startTeamsWatcher();
    chat.members = ['colleague@example.com'];
    chat.messages = burst(1);
    await vi.advanceTimersByTimeAsync(16_000);
    chat.members.push('stranger@example.com');
    chat.messages.push({ id: 'tm-late', email: 'stranger@example.com', text: 'I just joined', at: new Date(Date.now() + 1000).toISOString() });
    await vi.advanceTimersByTimeAsync(15_000);
    expect((w.world.db!.prepare("SELECT sender_id AS s FROM messages WHERE external_message_id = 'tm-late'").get() as { s: string }).s).toBe('stranger@example.com');
  });
});
