// With two Microsoft accounts connected for the agent, Teams messages to either are read, each stored once.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as w from './mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../microsoft/client.js', async () => (await import('./mail-world.js')).graphClientModule());
import '../../db/migrations.js';
import { startTeamsWatcher, stopTeamsWatcher, getTeamsWatcherStatus } from '../teams-watcher.js';
import { watcherCardStands } from '../watcher-owner-cards.js';
import { toldWords } from '../../healer/owner-notices.js';

interface Msg { id: string; from: string; at: string }
// Each account's chats, by chat id; `down` accounts have a sign-in that no longer works.
const teams: Record<string, Record<string, Msg[]>> = {};
const down = new Set<string>();
const asked = new Set<string>();

const says = (accounts: string[], chatId: string, id: string, from = 'colleague', at = Date.now() + 1000) => {
  for (const a of accounts) (teams[a][chatId] ??= []).push({ id, from, at: new Date(at).toISOString() });
};
const stored = (id: string) => w.rows('SELECT inbound_meta FROM messages WHERE external_message_id = ?', id);
const account = (id: string) => JSON.parse(stored(id)[0].inbound_meta as string).teamsAccount as string;
const tick = () => vi.advanceTimersByTimeAsync(16_000);

beforeEach(async () => {
  await w.freshWorld();
  down.clear();
  asked.clear();
  teams['agent'] = {};
  teams['acct-second'] = {};
  w.msGraphRead.mockImplementation(async (...args: unknown[]) => {
    const url = args[0] as string;
    const me = args[5] as string;
    asked.add(me);
    if (down.has(me)) return { ok: false, error: 'token expired' };
    if (url.startsWith('me?')) return { ok: true, data: { id: `u-${me}` } };
    if (url.startsWith('me/chats')) {
      return { ok: true, data: { value: Object.entries(teams[me]).map(([id, m]) => ({ id, topic: null, chatType: id.startsWith('group') ? 'group' : 'oneOnOne', lastMessagePreview: { createdDateTime: m[m.length - 1].at } })) } };
    }
    const chatId = /^chats\/([^/]+)\//.exec(url)![1];
    if (url.includes('/members')) return { ok: true, data: { value: [{ userId: 'u-colleague', email: 'colleague@example.com' }] } };
    return { ok: true, data: { value: [...teams[me][chatId]].reverse().map((m) => ({ id: m.id, createdDateTime: m.at, from: { user: { id: `u-${m.from}` } }, body: { content: m.id, contentType: 'text' }, messageType: 'message' })) } };
  });
  await w.addMailbox('outlook', 'agent', 'desk@example.com', 'agent', null, false);
  await w.addMailbox('outlook', 'agent', 'second@example.com', 'acct-second', null, false);
  w.world.db!.prepare("UPDATE microsoft_accounts SET enabled_services = '{\"teams\":true}'").run();
  w.world.db!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'primary')").run();
  vi.useFakeTimers();
});
afterEach(() => { stopTeamsWatcher(); vi.useRealTimers(); });

describe("Teams with two of the agent's accounts", () => {
  it('reads a message to the second account and names that account on it', async () => {
    startTeamsWatcher();
    says(['acct-second'], 'chat-b', 'tm-second');
    await tick();
    expect(stored('tm-second')).toHaveLength(1);
    expect(account('tm-second')).toBe('second@example.com');
  });

  it('tells the agent which account to answer a group chat from', async () => {
    w.world.db!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('teams_approved_senders', ?)").run(JSON.stringify([{ address: 'colleague@example.com', name: 'Colleague' }]));
    startTeamsWatcher();
    says(['acct-second'], 'group-b', 'tm-group');
    await tick();
    const { content } = w.rows("SELECT content FROM messages WHERE external_message_id = 'tm-group'")[0] as { content: string };
    expect(content).toContain('call teams_send_message with the chat_id and account shown below');
    expect(content).toContain('Your account it came to: second@example.com\nChat ID: group-b');
  });

  it('stores a chat both are in once, and takes neither one\'s own words as incoming', async () => {
    const before = getTeamsWatcherStatus().totalNotifications;
    startTeamsWatcher();
    says(['agent', 'acct-second'], 'chat-both', 'tm-shared');
    says(['agent', 'acct-second'], 'chat-both', 'tm-own', 'acct-second', Date.now() + 2000);
    await tick();
    expect(stored('tm-shared')).toHaveLength(1);
    expect(account('tm-shared')).toBe('desk@example.com');
    expect(stored('tm-own')).toHaveLength(0);
    expect(getTeamsWatcherStatus().totalNotifications - before).toBe(1);
  });

  it('knows the words of an account that is signed out as its own, in a chat both are in', async () => {
    w.world.db!.prepare("UPDATE microsoft_accounts SET connected = 0, graph_user_id = 'u-agent' WHERE id = 'agent'").run();
    startTeamsWatcher();
    says(['acct-second'], 'group-both', 'tm-own-words', 'agent');
    says(['acct-second'], 'group-both', 'tm-theirs', 'colleague', Date.now() + 2000);
    await tick();
    expect(stored('tm-own-words')).toHaveLength(0);
    expect(stored('tm-theirs')).toHaveLength(1);
  });

  it('starts an account added later from now, and goes on without one that is removed', async () => {
    const { deleteMicrosoftAccount } = await import('../../microsoft/accounts.js');
    deleteMicrosoftAccount('acct-second');
    startTeamsWatcher();
    await tick();
    says(['acct-second'], 'chat-b', 'tm-history', 'colleague', Date.now() - 3 * 86_400_000);
    says(['acct-second'], 'chat-c', 'tm-an-hour-ago', 'colleague', Date.now() - 3_600_000);
    await w.addMailbox('outlook', 'agent', 'second@example.com', 'acct-second', null, false);
    await tick();
    expect(asked.has('acct-second')).toBe(true);
    says(['acct-second'], 'chat-b', 'tm-new');
    await tick();
    expect(w.rows('SELECT external_message_id AS id FROM messages')).toEqual([{ id: 'tm-new' }]);
    down.add('acct-second');
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(watcherCardStands('teams:acct-second')).toBe(true);
    deleteMicrosoftAccount('acct-second');
    expect(watcherCardStands('teams:acct-second')).toBe(false);
    says(['agent'], 'chat-a', 'tm-first');
    await tick();
    expect(stored('tm-first')).toHaveLength(1);
    expect(getTeamsWatcherStatus()).toMatchObject({ lastPollOk: true, lastPollError: null });
  });

  it("keeps the first account's saved places: nothing old is read again, nothing since is missed", async () => {
    const since = new Date(Date.now() - 60_000).toISOString();
    w.world.db!.prepare("INSERT INTO config (key, value) VALUES ('teams_chat_cursors', ?)").run(JSON.stringify({ since, chats: { 'chat-a': since } }));
    says(['agent'], 'chat-a', 'tm-old', 'colleague', Date.now() - 120_000);
    says(['agent'], 'chat-a', 'tm-while-away', 'colleague', Date.now() - 30_000);
    says(['acct-second'], 'chat-b', 'tm-second-old', 'colleague', Date.now() - 30_000);
    startTeamsWatcher();
    await tick();
    expect(stored('tm-old')).toHaveLength(0);
    expect(stored('tm-while-away')).toHaveLength(1);
    expect(stored('tm-second-old')).toHaveLength(0);
  });

  it('goes on reading one account while the other fails, says which, and reads its messages once it is back', async () => {
    startTeamsWatcher();
    await tick();
    down.add('agent');
    says(['agent'], 'chat-a', 'tm-first');
    says(['acct-second'], 'chat-b', 'tm-second');
    await tick();
    expect(stored('tm-second')).toHaveLength(1);
    expect(getTeamsWatcherStatus()).toMatchObject({ lastPollOk: false, lastPollError: 'desk@example.com: token expired' });
    down.clear();
    await tick();
    expect(stored('tm-first')).toHaveLength(1);
    expect(getTeamsWatcherStatus()).toMatchObject({ lastPollOk: true, lastPollError: null });
  });

  it("keeps the second account's failure card while it fails, and ends it when it is back", async () => {
    startTeamsWatcher();
    down.add('acct-second');
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(watcherCardStands('teams:acct-second')).toBe(true);
    expect(watcherCardStands('teams:teams')).toBe(false);
    expect(toldWords('watcher:teams:acct-second')).toMatch(/^Teams watcher for second@example\.com has been failing/);
    down.clear();
    await tick();
    expect(watcherCardStands('teams:acct-second')).toBe(false);
  });

  it('leaves a personal account alone', async () => {
    w.world.db!.prepare("UPDATE microsoft_accounts SET account_type = 'msa' WHERE id = 'acct-second'").run();
    startTeamsWatcher();
    await tick();
    expect([...asked]).toEqual(['agent']);
    expect(getTeamsWatcherStatus().lastPollOk).toBe(true);
  });
});
