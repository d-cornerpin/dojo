// The Teams watcher runs whether or not the account is there: one signed in or repaired later is watched, and one signed
// in after a disconnect starts from now.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as w from './mail-world.js';
import { chat, serveTeams } from './teams-world.js';
vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../microsoft/client.js', async () => (await import('./mail-world.js')).graphClientModule());
import '../../db/migrations.js';
import { insertMicrosoftAccount, updateMicrosoftAccount } from '../../microsoft/accounts.js';
import { disconnectMicrosoftAccount } from '../../microsoft/auth.js';
import { startTeamsWatcher, stopTeamsWatcher } from '../teams-watcher.js';

const ON = { email: 'agent.box@example.com', connected: true, enabled: true, enabledServices: JSON.stringify({ teams: true }) };
const says = (id: string, at = Date.now()) => { chat.messages.push({ id, email: 'colleague@example.com', text: id, at: new Date(at).toISOString() }); };
const stored = (id: string) => w.rows('SELECT id FROM messages WHERE external_message_id = ?', id).length;
const tick = () => vi.advanceTimersByTimeAsync(16_000);

beforeEach(async () => { await w.freshWorld(); serveTeams(); vi.useFakeTimers(); });
afterEach(() => { stopTeamsWatcher(); vi.useRealTimers(); });

describe('the Teams watcher', () => {
  it('started while the login had ended reads once the account is back', async () => {
    insertMicrosoftAccount({ id: 'agent', kind: 'agent', ...ON, connected: false });
    startTeamsWatcher();
    await tick();
    updateMicrosoftAccount('agent', { connected: true });
    await tick();
    says('tm-back', Date.now());
    await tick();
    expect(stored('tm-back')).toBe(1);
  });

  it('does not replay what was said while the card was disconnected', async () => {
    insertMicrosoftAccount({ id: 'agent', kind: 'agent', ...ON });
    startTeamsWatcher();
    await tick();
    disconnectMicrosoftAccount('agent');
    await tick();
    says('tm-gap');
    await vi.advanceTimersByTimeAsync(3_600_000);
    updateMicrosoftAccount('agent', ON);
    stopTeamsWatcher();
    startTeamsWatcher();   // what the sign-in route does
    await tick();
    expect(stored('tm-gap')).toBe(0);
  });

  it('does not answer what was written while Teams was switched off', async () => {
    insertMicrosoftAccount({ id: 'agent', kind: 'agent', ...ON });
    startTeamsWatcher();
    await tick();
    updateMicrosoftAccount('agent', { enabledServices: JSON.stringify({ teams: false }) });
    await tick();
    says('tm-off');
    await vi.advanceTimersByTimeAsync(3_600_000);
    updateMicrosoftAccount('agent', ON);
    await tick();
    expect(stored('tm-off')).toBe(0);
    says('tm-on');
    await tick();
    expect(stored('tm-on')).toBe(1);
  });
});
