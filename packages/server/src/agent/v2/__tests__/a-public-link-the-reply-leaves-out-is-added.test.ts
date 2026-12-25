// A public link the reply leaves out is added to it, by text and in the dashboard chat.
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
const tunnel = 'https://dojo.example.com';
vi.mock('../../../services/tunnel.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTunnelStatus: () => ({ mode: 'named', status: 'active', url: 'https://dojo.example.com' }), outsideBase: () => 'https://dojo.example.com' }));

import '../../tools/cat/comms.js';
import { setCurrentCanvas } from '../../canvas-state.js';
import { freshLinkTurn, useTool, textReply, dashboardReply } from './helpers/linked-reply.js';

const page = path.join(fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'public-link-')), 'plan.html');
fs.writeFileSync(page, '<p>the plan</p>');

beforeEach(freshLinkTurn);

describe('a public link the reply leaves out is added to it', () => {
  it('a contact who was told "here is the link" gets it', async () => {
    await useTool('share_publicly', { source_path: page });
    expect(await textReply('Here is the link!')).toContain(`Download: ${tunnel}/share/`);
  });

  it('the owner gets the public address of a page written this turn, not a download of the file', async () => {
    await useTool('file_write', { path: page, content: '<p>the plan</p>' });
    await useTool('share_publicly', { source_path: page });
    const sent = await textReply('Here is the link!', 'owner');
    expect(sent).toContain(`${tunnel}/share/`);
    expect(sent).not.toContain('/api/upload/download/');
  });

  it('in the dashboard chat it is added though the page stands open in the canvas', async () => {
    await useTool('share_publicly', { source_path: page });
    setCurrentCanvas('agent-main', { path: page } as never);
    expect(await dashboardReply('Here is the link!')).toContain(`Download: ${tunnel}/share/`);
  });

  it('a reply that already holds it gets no second line', async () => {
    const url = /https\S+/.exec(await useTool('share_publicly', { source_path: page }))![0];
    expect(await textReply(`Here: ${url}`)).toBe(`Here: ${url}`);
  });
});
