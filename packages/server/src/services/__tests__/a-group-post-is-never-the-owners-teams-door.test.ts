// The owner's Teams door is his direct chat: a later post of his in a group does not move it, and with no direct
// chat there is no Teams door.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from './mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('./mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('./mail-world.js')).wsModule());

import '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { sendReachedOwner } from '../owner-now.js';

const wrote = (chatId: string, chatType: 'dm' | 'group'): void => {
  insertMessage({ agentId: 'primary', role: 'user', content: 'hi', channel: 'teams', senderId: 'owner@example.com',
    inboundMeta: JSON.stringify({ channel: 'teams', sender: 'owner@example.com', chatId, chatType }) });
};

beforeEach(async () => {
  await w.freshWorld();
  w.world.db!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('teams_approved_senders', ?)")
    .run(JSON.stringify([{ address: 'owner@example.com', name: 'Owner', is_primary: true, sharing_level: 'open_book' }]));
});

describe('the owner on Teams', () => {
  it('is reached in his direct chat, not in the group he wrote in last', () => {
    wrote('chat-direct', 'dm');
    wrote('chat-group', 'group');
    const reached = sendReachedOwner();
    expect(reached('teams', 'chat-direct')).toBe(true);
    expect(reached('teams', 'chat-group')).toBe(false);
  });

  it('has no door while he only wrote in a group', () => {
    wrote('chat-group', 'group');
    expect(sendReachedOwner()('teams', 'chat-group')).toBe(false);
  });
});
