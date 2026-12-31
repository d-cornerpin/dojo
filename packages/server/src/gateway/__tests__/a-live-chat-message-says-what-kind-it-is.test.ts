// A chat message sent to an open dashboard says what kind of message its saved row is, as a reload does, and
// carries none of the row itself. The server still reads the row: the delivery is recorded.
import { it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';
import type { WSContext } from 'hono/ws';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../config/loader.js', async (orig) => ({
  ...(await orig<typeof import('../../config/loader.js')>()),
  getJwtSecret: () => 'test-secret',
}));
vi.mock('../../google/reauth-notice.js', () => ({ flushPendingGoogleReauthToast: () => undefined }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { broadcast, verifyAndTrackClient, removeClient } from '../ws.js';

it('sends the display kind and leaves the row behind', () => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES ('a1', 'Helper', 'idle')").run();
  insertMessage({ id: 'm1', agentId: 'a1', role: 'assistant', content: 'Checking.', displayKind: 'working-note' });
  const sent: Array<{ row?: unknown; message: { displayKind?: string } }> = [];
  const socket = { send: (d: string) => sent.push(JSON.parse(d)), close: () => undefined } as unknown as WSContext;
  verifyAndTrackClient(socket, jwt.sign({ userId: 'owner' }, 'test-secret'));

  broadcast({ type: 'chat:message', agentId: 'a1', message: { id: 'm1', role: 'assistant', content: 'Checking.' } } as unknown as Parameters<typeof broadcast>[0]);

  expect(sent).toHaveLength(1);
  expect(sent[0].message.displayKind).toBe('working-note');
  expect(sent[0]).not.toHaveProperty('row');
  expect(mockDb.current.prepare('SELECT message_id FROM deliveries').all()).toEqual([{ message_id: 'm1' }]);
  removeClient(socket);
  mockDb.current.close();
});
