// A scripted Teams for the Teams watcher tests: one chat whose messages a test sets, served the way Graph serves them
// (newest first, in pages of `$top` with a next link), with the chat's newest message time on the chat list. Uses the Graph fake of `mail-world.ts`.
import * as w from './mail-world.js';

export interface TeamsMsg { id: string; email: string; text: string; at: string; files?: string[]; mine?: boolean; tenant?: string; html?: boolean }
export const chat = { type: 'oneOnOne' as 'oneOnOne' | 'group', messages: [] as TeamsMsg[], members: [] as string[], membersFail: false, messagesFail: false };
const MEMBERS = ['colleague@example.com', 'stranger@example.com', 'owner@example.com'];

/** The agent's one connected Microsoft account, which has Teams. */
export const agentOnTeams = (): Promise<void> => w.addMailbox('outlook', 'agent', 'desk@example.com', 'agent', null, false);

export function serveTeams(): void {
  chat.type = 'oneOnOne';
  chat.messages = [];
  chat.members = [...MEMBERS];
  chat.membersFail = false;
  chat.messagesFail = false;
  w.msGraphRead.mockImplementation(async (url: string) => {
    if (url.startsWith('me?')) return { ok: true, data: { id: 'me-1' } };
    if (url.startsWith('me/chats')) {
      const newest = chat.messages.map((m) => m.at).sort().pop();
      return { ok: true, data: { value: [{ id: 'chat-1', topic: null, chatType: chat.type, lastUpdatedDateTime: '2026-01-01T00:00:00.000Z', ...(newest ? { lastMessagePreview: { createdDateTime: newest } } : {}) }] } };
    }
    if (url.startsWith('chats/chat-1/members')) return chat.membersFail ? { ok: false, error: 'members refused' } : { ok: true, data: { value: chat.members.map((email) => ({ userId: `u-${email}`, email })) } };
    if (url.startsWith('chats/chat-1/messages')) {
      if (chat.messagesFail) return { ok: false, error: 'Forbidden' };
      const top = Number(/\$top=(\d+)/.exec(url)?.[1] ?? 20);
      const skip = Number(/skip=(\d+)/.exec(url)?.[1] ?? 0);
      const next = skip + top < chat.messages.length ? { '@odata.nextLink': `chats/chat-1/messages?skip=${skip + top}&$top=${top}` } : {};
      return { ok: true, data: { ...next, value: [...chat.messages].reverse().slice(skip, skip + top).map((m) => ({
        id: m.id, createdDateTime: m.at, from: { user: { id: m.mine ? 'me-1' : `u-${m.email}`, displayName: 'Someone', tenantId: m.tenant ?? 'tenant-1' } },
        body: { content: m.text, contentType: m.html ? 'html' : 'text' }, messageType: 'message', attachments: (m.files ?? []).map((name) => ({ name })),
      })) } };
    }
    return { ok: false, error: 'unexpected Graph call' };
  });
}
