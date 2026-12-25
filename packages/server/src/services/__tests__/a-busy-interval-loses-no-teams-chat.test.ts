// When more chats moved since the last look than one page of the chat list holds, the later pages are read too,
// and one of those that could not be read is read at a later look.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as w from './mail-world.js';
vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('./mail-world.js')).runtimeModule());
vi.mock('../../microsoft/client.js', async () => (await import('./mail-world.js')).graphClientModule());
vi.mock('../../microsoft/accounts.js', async (orig) => ({ ...(await orig<typeof import('../../microsoft/accounts.js')>()), getPrimaryMicrosoftAccount: () => ({ id: 'acct-1' }) }));
vi.mock('../../microsoft/auth.js', async (orig) => ({ ...(await orig<typeof import('../../microsoft/auth.js')>()), isMicrosoftEnabled: () => true, isMicrosoftConnected: () => true, getEnabledMsServices: () => ({ teams: true }) }));
import '../../db/migrations.js';
import { startTeamsWatcher, stopTeamsWatcher } from '../teams-watcher.js';

beforeEach(async () => { await w.freshWorld(); vi.useFakeTimers(); });
afterEach(() => { stopTeamsWatcher(); vi.useRealTimers(); });

/** 51 chats with one new message each; `refused` answers whether this read of a chat fails. */
function fiftyOneChatsMoved(refused: (chat: string) => boolean = () => false): void {
  const at = new Date(Date.now() + 1000).toISOString();
  const chats = Array.from({ length: 51 }, (_, i) => ({ id: `chat-${i}`, topic: null, chatType: 'oneOnOne', lastMessagePreview: { createdDateTime: at } }));
  w.msGraphRead.mockImplementation(async (url: string) => {
    if (url.startsWith('me?')) return { ok: true, data: { id: 'me-1' } };
    if (url === 'chats-page-2') return { ok: true, data: { value: chats.slice(50) } };
    if (url.startsWith('me/chats')) return { ok: true, data: { value: chats.slice(0, 50), '@odata.nextLink': 'chats-page-2' } };
    if (url.includes('/members')) return { ok: true, data: { value: [] } };
    const chat = /^chats\/([^/]+)\/messages/.exec(url)?.[1] ?? '';
    if (refused(chat)) return { ok: false, error: 'Too many requests' };
    return { ok: true, data: { value: [{ id: `msg-${chat}`, createdDateTime: at, from: { user: { id: 'u-1', displayName: 'Someone' } }, body: { content: 'hi', contentType: 'text' }, messageType: 'message' }] } };
  });
}
const stored = (chat: string) => w.rows(`SELECT id FROM messages WHERE external_message_id = 'msg-${chat}'`);

describe('fifty-one chats moved between two looks', () => {
  it('the last one is read too', async () => {
    startTeamsWatcher();
    fiftyOneChatsMoved();
    await vi.advanceTimersByTimeAsync(16_000);
    expect(stored('chat-50')).toHaveLength(1);
  });

  it('the last one is read at the next look when its first read fails', async () => {
    startTeamsWatcher();
    let failures = 1;
    fiftyOneChatsMoved((chat) => chat === 'chat-50' && failures-- > 0);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(stored('chat-50')).toHaveLength(1);
  });
});
