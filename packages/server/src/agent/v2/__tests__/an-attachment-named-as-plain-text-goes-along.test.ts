// A small model names its one attachment as text where a list is declared: the file goes with the words.
// Driven through executeTool, with a stand-in `imsg`.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

import '../../tools/cat/comms.js';
import { homeDir } from '../../../home.js';
import { AGENT } from './helpers/reply-sender.js';
import { imsgToolWorld, imsgCalls, requestByIMessage, imessageSend } from './helpers/imsg-tool-send.js';

let invoice = '';
imsgToolWorld('exit 0');
beforeAll(() => {
  const dir = path.join(homeDir(), '.dojo', 'uploads', AGENT);
  fs.mkdirSync(dir, { recursive: true });
  invoice = path.join(dir, 'invoice, March.pdf');
  fs.writeFileSync(invoice, 'PDF');
});

describe('an attachment sent as text', () => {
  it('a bare path, and a list spelled as text, each send the file', async () => {
    const filesSent = (): number => imsgCalls().filter((c) => c.includes('invoice, March.pdf')).length;
    requestByIMessage();
    for (const [n, attachments] of [invoice, JSON.stringify([invoice])].entries()) {
      await imessageSend({ message: `Invoice, copy ${n + 1}.`, attachments });
      expect(filesSent()).toBe(n + 1);
    }
  });
});
