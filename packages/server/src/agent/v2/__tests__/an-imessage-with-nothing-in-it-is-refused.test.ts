// The agent's own iMessage whose words clean to nothing, with no file, is refused: nothing is sent, no row is
// written, and the request it would have answered stays open. Driven through executeTool, with a stand-in `imsg`.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

import '../../tools/cat/comms.js';
import { testDb } from './helpers/reply-sender.js';
import { imsgToolWorld, imsgCalls, requestByIMessage, imessageSend, askState } from './helpers/imsg-tool-send.js';

imsgToolWorld();

describe('an iMessage with nothing in it', () => {
  // Blank, and words the iMessage cleaning empties (a literal backslash-n).
  for (const message of ['', '   ', '\\n']) {
    it(`is refused for message ${JSON.stringify(message)}: nothing sent, no row, the request stays open`, async () => {
      const id = requestByIMessage();
      expect(JSON.stringify(await imessageSend({ message }))).toContain('iMessage NOT sent - the message is empty');
      expect(imsgCalls(), 'imsg never ran').toEqual([]);
      expect(testDb().prepare('SELECT COUNT(*) AS n FROM deliveries').get()).toEqual({ n: 0 });
      expect(askState(id).state).toBe('claimed');
    });
  }
});
