// Every new message of a chat is stored, however many came between two polls, in the order it was written.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as w from './mail-world.js';
import { chat, serveTeams, agentOnTeams } from './teams-world.js';
vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../microsoft/client.js', async () => (await import('./mail-world.js')).graphClientModule());
import '../../db/migrations.js';
import { startTeamsWatcher, stopTeamsWatcher } from '../teams-watcher.js';
beforeEach(async () => { await w.freshWorld(); serveTeams(); await agentOnTeams(); vi.useFakeTimers(); });
afterEach(() => { stopTeamsWatcher(); vi.useRealTimers(); });
const storedIds = () => (w.world.db!.prepare("SELECT external_message_id AS id FROM messages WHERE channel = 'teams' ORDER BY seq").all() as Array<{ id: string }>).map((r) => r.id);
/** `n` messages from `email`, one second apart, all newer than a watcher started now. */
const burst = (n: number, email = 'colleague@example.com') => Array.from({ length: n }, (_, i) => ({ id: `tm-${i}`, email, text: `line ${i}`, at: new Date(Date.now() + 1000 * (i + 1)).toISOString() }));

describe('a burst of Teams messages', () => {
  it('is stored whole and oldest first, past the first page', async () => {
    startTeamsWatcher();
    chat.messages = burst(120);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(storedIds()).toEqual(chat.messages.map((m) => m.id));
  });
});
