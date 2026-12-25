// A link that only this Mac can open, pasted into a reply by the model, never goes to a phone: the reply says so instead.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
const ownSend = vi.hoisted(() => vi.fn(async (_to: string, _text: string) => ({ ok: true, sentFiles: [], failedFiles: [], heldFiles: [], textSent: true, textTimedOut: false, fileWhy: null, textWhy: null })));
vi.mock('../../../services/imessage-bridge.js', async (orig) => ({
  ...(await import('./helpers/reply-sender.js')).bridgeMock(await orig()), sendIMessageWithAttachments: ownSend, getIMBridgeStatus: () => ({ running: true }),
}));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../services/tunnel.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTunnelStatus: () => ({ mode: 'quick', status: 'stopped', url: null }), outsideBase: () => null }));

import '../../tools/cat/comms.js';
import { freshLinkTurn, useTool, textReply } from './helpers/linked-reply.js';
import { imessageTurn } from './helpers/imessage-turn.js';
import { imessage, PERSON } from './helpers/reply-sender.js';
import { deliverDueReplies } from '../channel-sender.js';

const file = path.join(fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'local-link-')), 'budget.txt');
fs.writeFileSync(file, 'the budget');

beforeEach(freshLinkTurn);

describe('a link only this Mac can open never goes to a phone', () => {
  it.each([['share_file', 'budget.txt'], ['share_publicly', 'the file']])('the %s address in the reply gives way to the honest sentence', async (tool, name) => {
    const result = await useTool(tool, tool === 'share_file' ? { path: file } : { source_path: file });
    const url = /http:\/\/localhost\S+/.exec(result)![0];
    const sent = await textReply(`Here is the budget: ${url}.`);
    expect(sent).toBe(`Here is the budget: Download: ${name} opens only on the Mac running the Dojo until its tunnel is on.`);
  });

  it('sent early in the turn, it goes once and without the address', async () => {
    const url = /http:\/\/localhost\S+/.exec(await useTool('share_file', { path: file }))![0];
    const turn = imessageTurn();
    await turn.answerEarly(`Here is the budget: ${url}`);
    await turn.end(`Here is the budget: ${url}`);
    await deliverDueReplies(Date.now());
    expect(imessage.sent).toEqual(['Here is the budget: Download: budget.txt opens only on the Mac running the Dojo until its tunnel is on.']);
  });

  it('an address of an earlier turn is not sent either', async () => {
    const sent = await textReply('Still here: http://localhost:3001/api/upload/download/0a1b2c3d-0000-4000-8000-000000000000');
    expect(sent).not.toContain('localhost');
    expect(sent).toContain('opens only on the Mac');
  });

  it('the agent\'s own text goes without the address too', async () => {
    const url = /http:\/\/localhost\S+/.exec(await useTool('share_file', { path: file }))![0];
    await useTool('imessage_send', { recipient: PERSON, message: `Here is the budget: ${url}` });
    expect(ownSend.mock.calls[0][1]).toBe('Here is the budget: Download: budget.txt opens only on the Mac running the Dojo until its tunnel is on.');
  });

  it('another program of the Mac keeps its address', async () => {
    expect(await textReply('The preview runs at http://localhost:5173/')).toContain('http://localhost:5173/');
  });
});
