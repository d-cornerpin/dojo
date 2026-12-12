// On the dashboard the opened file is enough: a write makes no link, and the reply gets no "Download:" line.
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
vi.mock('../../../services/tunnel.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTunnelStatus: () => ({ status: 'active', url: 'https://dojo.example.com' }), outsideBase: () => 'https://dojo.example.com' }));

import { runMigrations } from '../../../db/migrations.js';
import { freshReplyDb, personTurn, testDb, AGENT } from './helpers/reply-sender.js';
import { asTurn, openTurnContext, endTurnContext } from '../../turn-context.js';
import { routeTerminalReply } from '../steps/finalize/route-reply.js';
import { executeTool } from '../../tools/index.js';
import { initState, type AgentTurnState } from '../state.js';

const dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dash-link-'));
const root = { kind: 'ask' as const, id: 'ask-1', sourceMessageId: null, conversationId: 'conv-1' };

beforeEach(() => freshReplyDb(runMigrations));

describe('a file written on a dashboard turn gets no link', () => {
  it('the write result names no link, no link is made, and the reply gets no Download line', async () => {
    const [fake, bare] = personTurn('the report is written', { channel: 'imessage' }, 1) as unknown as [Partial<AgentTurnState>, { turnCtx: object }];
    const dashboard = { kind: 'person', isOwner: true, boundChannel: 'dashboard', autoRoutes: true, deliveryChannel: 'dashboard', routed: false, inboundChannel: 'dashboard', senderId: null };
    const ctx = { ...bare, turnCtx: { ...bare.turnCtx, address: dashboard }, broadcast: () => {} } as never;
    const turnState = { ...initState({ agentId: AGENT, turnNumber: 1 } as Parameters<typeof initState>[0]), ...fake, inboundChannel: 'dashboard' } as AgentTurnState;
    endTurnContext(AGENT);
    Object.assign(openTurnContext(AGENT), { turnNumber: 1, root });
    const out = JSON.stringify(await executeTool(AGENT, { id: 'w-1', name: 'file_write', arguments: { path: path.join(dir, 'report.dat'), content: 'totals' } }));
    const after = await asTurn(AGENT, { turnNumber: 1, root, convKey: null }, () => routeTerminalReply(turnState, ctx));
    endTurnContext(AGENT);

    expect(out).not.toContain('Download');
    expect((testDb().prepare('SELECT COUNT(*) AS n FROM shared_files').get() as { n: number }).n).toBe(0);
    expect(after.lastAssistantTextForIM).toBe('the report is written');
    expect(testDb().prepare("SELECT content FROM messages WHERE content LIKE '%Download:%'").all()).toEqual([]);
  });
});
