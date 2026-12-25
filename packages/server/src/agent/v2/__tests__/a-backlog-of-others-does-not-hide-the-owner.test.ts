// Every open request of the session is read, so the owner is served first behind any number of other people's.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { AGENT, freshDesk } from './helpers/scripted-turn.js';
import { nextOwed } from '../owed.js';
import { insertMessage } from '../../../memory/message-store.js';
import { askIdForMessage } from '../../../work/store.js';
import { runMigrations } from '../../../db/migrations.js';

const ask = (id: string, sender: string, relation: 'owner' | 'approved'): void => {
  insertMessage({
    id, agentId: AGENT, role: 'user', content: 'can you check?', channel: 'imessage', senderId: sender, authorized: true,
    inboundMeta: JSON.stringify({ channel: 'imessage', sender, authorized: true, relation }),
  });
};

beforeEach(() => freshDesk(runMigrations));

describe('a backlog of other people\'s messages', () => {
  it('does not hide the owner\'s own, which is served first', () => {
    for (let i = 0; i < 60; i++) ask(`contact-${i}`, `person${i}@example.com`, 'approved');
    ask('mine', 'owner@example.com', 'owner');
    const due = nextOwed(AGENT);
    expect(due[0].ref).toBe(askIdForMessage('mine'));
    expect(due).toHaveLength(61);
  });
});
