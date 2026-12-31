// A file the agent writes on a text turn reaches the owner as one "Download:" line: a link that opens off the Mac
// while the tunnel runs, else a line saying it opens only on the Mac. A key file never gets a link.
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
const tunnel = vi.hoisted(() => ({ url: null as string | null }));
// Not on top of the real module: loading that loads the tools, which would then hold the real address.
vi.mock('../../../services/tunnel.js', () => ({ getTunnelStatus: () => (tunnel.url ? { status: 'active', url: tunnel.url } : { status: 'stopped', url: null }), outsideBase: () => tunnel.url }));

import { runMigrations } from '../../../db/migrations.js';
import { deliverDueReplies } from '../channel-sender.js';
import { freshReplyDb, imessage, personTurn, AGENT } from './helpers/reply-sender.js';
import { asTurn, openTurnContext, endTurnContext } from '../../turn-context.js';
import { routeTerminalReply } from '../steps/finalize/route-reply.js';
import { executeTool } from '../../tools/index.js';
import { initState, type AgentTurnState } from '../state.js';

const dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'text-link-'));
const root = { kind: 'ask' as const, id: 'ask-1', sourceMessageId: null, conversationId: 'conv-1' };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date());
  freshReplyDb(runMigrations);
  tunnel.url = null;
});

async function writeThenReply(file: string): Promise<string> {
  const [fake, bare] = personTurn('here is the menu', { channel: 'imessage' }, 1) as unknown as [Partial<AgentTurnState>, { counterparty: object }];
  const ctx = { ...bare, counterparty: { ...bare.counterparty, relation: 'owner' }, broadcast: () => {} } as never;
  const turnState = { ...initState({ agentId: AGENT, turnNumber: 1 } as Parameters<typeof initState>[0]), ...fake } as AgentTurnState;
  endTurnContext(AGENT);
  Object.assign(openTurnContext(AGENT), { turnNumber: 1, root });
  await executeTool(AGENT, { id: `w-${file}`, name: 'file_write', arguments: { path: file, content: 'soup, bread' } });
  await asTurn(AGENT, { turnNumber: 1, root, convKey: null }, () => routeTerminalReply(turnState, ctx));
  endTurnContext(AGENT);
  await deliverDueReplies(Date.now());
  return imessage.sent.join('\n');
}

describe('a text turn reply carries a link that opens off the Mac or says it will not', () => {
  it('with the tunnel on, the owner gets a link on the tunnel', async () => {
    tunnel.url = 'https://dojo.example.com';
    const sent = await writeThenReply(path.join(dir, 'menu.dat'));
    expect(sent).toMatch(/Download: https:\/\/dojo\.example\.com\/api\/upload\/download\/[0-9a-f-]{36}/);
  });

  it('with the tunnel off, no localhost link goes out; the line says the file opens only on the Mac', async () => {
    const sent = await writeThenReply(path.join(dir, 'menu2.dat'));
    expect(sent).not.toContain('localhost');
    expect(sent).toContain('menu2.dat');
    expect(sent).toMatch(/only on the Mac/i);
  });

  it('a key file gets no line at all', async () => {
    tunnel.url = 'https://dojo.example.com';
    const sent = await writeThenReply(path.join(dir, '.ssh', 'id_ed25519'));
    expect(sent).not.toContain('Download:');
    expect(sent).not.toContain('id_ed25519');
  });
});
