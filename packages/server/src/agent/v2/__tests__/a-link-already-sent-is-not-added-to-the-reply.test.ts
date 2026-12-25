// A link the agent already sent to somebody with a send tool is not added to the reply of the turn's person.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../services/tunnel.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTunnelStatus: () => ({ mode: 'named', status: 'active', url: 'https://dojo.example.com' }), outsideBase: () => 'https://dojo.example.com' }));

import '../../tools/cat/comms.js';
import { freshLinkTurn, useTool, sendSucceeded, textReply } from './helpers/linked-reply.js';

const file = path.join(fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'sent-link-')), 'budget.txt');
fs.writeFileSync(file, 'the budget');

const shareAndSend = async (tool: string, args: (url: string) => Record<string, unknown>): Promise<string> => {
  const url = /http\S+/.exec(await useTool('share_file', { path: file }))![0];
  await sendSucceeded(tool, args(url));
  return url;
};

beforeEach(freshLinkTurn);

describe('a link already sent to somebody is not added to the reply', () => {
  it('asked the owner by text: the contact gets no link', async () => {
    await shareAndSend('sms_send', (url) => ({ to: '+13035550111', body: `May this go out? ${url}` }));
    expect(await textReply('I will ask.')).toBe('I will ask.');
  });

  it('mailed to somebody else after the file was written: the owner gets a line of their own, not the mailed address', async () => {
    await useTool('file_write', { path: file, content: 'the budget' });
    const mailed = await shareAndSend('gmail_send', (url) => ({ to: 'books@example.com', subject: 'Budget', body: url }));
    const reply = await textReply('Sent to the bookkeeper.', 'owner');
    expect(reply).toContain('Download: https://dojo.example.com/api/upload/download/');
    expect(reply).not.toContain(mailed);
  });

  it('a send that does not hold the address leaves the link in the reply', async () => {
    await shareAndSend('sms_send', () => ({ to: '+13035550111', body: 'They asked for the budget.' }));
    expect(await textReply('Here it is.')).toContain('Download:');
  });
});
