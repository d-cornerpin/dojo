// A Teams message written as HTML reaches the agent as the sender wrote it: entities read, the list kept, the link's
// address kept, an emoji as its character and a pasted picture named.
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
import { startTeamsWatcher, stopTeamsWatcher } from '../teams-watcher.js';
const soon = () => new Date(Date.now() + 1000).toISOString();
beforeEach(async () => { await w.freshWorld(); serveTeams(); vi.useFakeTimers(); });
afterEach(() => { stopTeamsWatcher(); vi.useRealTimers(); });

async function arrives(html: string): Promise<string> {
  chat.messages = [{ id: 'tm-1', email: 'colleague@example.com', text: html, at: soon(), html: true }];
  startTeamsWatcher();
  await vi.advanceTimersByTimeAsync(16_000);
  stopTeamsWatcher();
  return (w.world.db!.prepare('SELECT content FROM messages WHERE external_message_id = ?').get('tm-1') as { content: string }).content;
}

describe('a Teams message written as HTML', () => {
  it('reads with its entities, list and link', async () => {
    const content = await arrives('<p>R&amp;D&#39;s&nbsp;plan:</p><ol><li>call the bank</li><li>pay the bill</li></ol><p><a href="https://example.com/report">this report</a></p>');
    expect(content).toContain("R&D's plan:");
    expect(content).toContain('- call the bank\n- pay the bill');
    expect(content).toContain('this report (https://example.com/report)');
  });

  it('is not empty when it is only an emoji or a picture', async () => {
    expect(await arrives('<p><emoji id="yes" alt="👍" title="Yes"></emoji></p><p><img src="https://example.com/s.png"></p>')).toMatch(/👍\s+\[picture\]/);
  });
});
