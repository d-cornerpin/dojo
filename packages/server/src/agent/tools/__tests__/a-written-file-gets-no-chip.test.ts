// A chip rides a reply only for a file the agent SHOWED, not for one it merely wrote.
// Writing a file still opens it in the dock (that is a preview), but the reply carries
// no "Open in canvas" chip; a file passed to canvas_render is the agent showing it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const broadcasts: Array<{ type: string }> = [];
const chips: Array<{ fileId: string; path: string }> = [];
let currentCanvas: { kind: string; path?: string } | null = null;

vi.mock('../../../gateway/ws.js', () => ({
  broadcast: (msg: { type: string }): void => { broadcasts.push(msg); },
}));
vi.mock('../../../db/connection.js', () => ({
  getDb: (): unknown => ({ prepare: () => ({ run: () => undefined, get: () => undefined }) }),
}));
vi.mock('../../../services/tunnel.js', () => ({
  getTunnelStatus: (): unknown => ({ status: 'inactive', url: null }),
  outsideBase: (): string | null => null,
}));
vi.mock('../../pending-attachments.js', () => ({
  queueLinkArtifact: (): void => {},
  queueCanvasDoc: (_agentId: string, doc: { fileId: string; path: string }): void => { chips.push(doc); },
}));
vi.mock('../../canvas-state.js', () => ({
  getCurrentCanvas: (): unknown => currentCanvas,
  setCurrentCanvas: (_a: string, c: { kind: string; path?: string }): void => { currentCanvas = c; },
}));

const { syncCanvasAfterWrite, openFileInCanvas, queueCanvasDocAttachment } = await import('../util.js');
const { mintCallCapability, attachCallCapability } = await import('../../effects/capability.js');
const { runWithToolCallId } = await import('../../turn-state.js');
type ResourceGrant = import('../../effects/capability.js').ResourceGrant;

const AGENT = 'chip-agent';
const scratch = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'no-chip-'));
const written = path.join(scratch, 'notes.md');
fs.writeFileSync(written, '# notes the agent never showed\n');
const produced = path.join(scratch, 'sheet.md');

function inCall<T>(grants: ResourceGrant[], tool: string, body: () => T): Promise<T> {
  return runWithToolCallId(AGENT, 'call-1', async () => {
    attachCallCapability(mintCallCapability({ agentId: AGENT, tool, callId: 'call-1', grants }));
    return body();
  });
}

const readGrant = (p: string): ResourceGrant => ({ kind: 'fs_read', at: 'path', lexical: p, real: p });

beforeEach(() => {
  broadcasts.length = 0;
  chips.length = 0;
  currentCanvas = null;
});

describe('the chips on a reply are the files the agent showed', () => {
  it('a written file opens in the canvas but queues no chip', async () => {
    const result = await inCall([readGrant(written)], 'file_write', () => syncCanvasAfterWrite(AGENT, written));
    expect(result.opened, 'the canvas still auto-opens').toBe(true);
    expect(broadcasts.map((b) => b.type)).toEqual(['dock:open']);
    expect(chips, 'the agent never showed it').toEqual([]);
  });

  it('a produced file opens the dock but queues no chip', async () => {
    fs.writeFileSync(produced, '# a document a pdf tool made\n');
    const result = await inCall([readGrant(produced)], 'pdf_create', () => openFileInCanvas(AGENT, produced));
    expect(result.opened, 'the dock still opens').toBe(true);
    expect(chips).toEqual([]);
  });

  it('a file canvas_render was told to show queues a chip', async () => {
    fs.writeFileSync(produced, '# a document to show\n');
    await inCall([readGrant(produced)], 'canvas_render', () => {
      queueCanvasDocAttachment(AGENT, produced, 'http://localhost:3001/api/upload/download/abc-123');
    });
    expect(chips, 'the agent showed it').toHaveLength(1);
    expect(chips[0].path).toBe(produced);
  });
});
