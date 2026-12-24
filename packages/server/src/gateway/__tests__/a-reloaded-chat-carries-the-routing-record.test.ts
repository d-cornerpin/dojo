// A chat read back from the server carries what a live message carries: the routing record the page takes the
// sender's name and the mailbox from.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());

import { freshDoneDb, doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { runMigrations } from '../../db/migrations.js';
import { insertMessageIfAbsent } from '../../memory/message-store.js';
import { chatRouter } from '../routes/chat.js';

describe('the chat history', () => {
  it('serves inboundMeta as it was stored', async () => {
    freshDoneDb();
    runMigrations();
    doneDb().prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES ('a1', 'Agent', 'idle', '1970-01-01')`).run();
    const inboundMeta = JSON.stringify({ channel: 'teams', senderName: 'Sam Example' });
    insertMessageIfAbsent({ id: 'm1', agentId: 'a1', role: 'user', content: 'hello', inboundMeta });

    const body = await (await chatRouter.request('/a1/messages')).json() as { data: Array<{ inboundMeta: string | null }> };
    expect(body.data.map((m) => m.inboundMeta)).toEqual([inboundMeta]);
  });
});
