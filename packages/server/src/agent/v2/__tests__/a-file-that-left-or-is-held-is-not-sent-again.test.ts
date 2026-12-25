// The agent's own iMessage with files: what went, and what Messages still holds, is taken off the reply's queue,
// whatever else in the send failed; only a file that really failed stays for the reply. Real imessage_send and result
// step, with the one file send answered here.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return {
    ...real,
    getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }),
    sendIMessageWithAttachment: async (_to: string, file: string) =>
      file.endsWith('held.png') ? real.STILL_UPLOADING : file.endsWith('missed.png') ? 'Messages could not send it' : null,
  };
});

import '../../tools/cat/comms.js';
import { homeDir } from '../../../home.js';
import { toolResultOf } from '../../tool-outcome.js';
import { queuePendingAttachments } from '../../pending-attachments.js';
import { initState } from '../state.js';
import { recordToolResultEffects } from '../steps/execute/post-result.js';
import { testDb, AGENT, PERSON } from './helpers/reply-sender.js';
import { imsgToolWorld, requestByIMessage, imessageSend } from './helpers/imsg-tool-send.js';

imsgToolWorld();
const file = (name: string): string => path.join(homeDir(), '.dojo', 'uploads', AGENT, `${name}.png`);
beforeAll(() => {
  fs.mkdirSync(path.dirname(file('went')), { recursive: true });
  for (const k of ['went', 'held', 'missed']) fs.writeFileSync(file(k), 'PNG');
});

/** Queues `names` for the reply, sends them to the person by the tool, and returns the files still queued. */
async function leftForTheReply(names: string[], message: string): Promise<string[]> {
  requestByIMessage();
  queuePendingAttachments(AGENT, names.map((n) => ({ fileId: n, filename: `${n}.png`, mimeType: 'image/png', size: 3, path: file(n), category: 'image' as const })));
  const tc = { id: 'call-im', name: 'imessage_send', arguments: { recipient: PERSON, message, attachments: names.map(file) } };
  const result = toolResultOf(await imessageSend(tc.arguments));
  const counterparty = { kind: 'user', channel: 'imessage', senderId: PERSON };
  await recordToolResultEffects(initState({ agentId: AGENT, turnNumber: 7 } as never), tc, result, { agentId: AGENT, turnNumber: 7, db: testDb(), counterparty, persistRoutingMarker: () => {} } as never);
  const rows = testDb().prepare("SELECT payload_json FROM turn_artifacts WHERE kind = 'attachment' AND delivered_at IS NULL").all() as Array<{ payload_json: string }>;
  return rows.map((r) => (JSON.parse(r.payload_json) as { filename: string }).filename);
}

describe('a file that left, or that Messages holds', () => {
  it('held, with words: nothing is left for the reply', async () => {
    expect(await leftForTheReply(['held'], 'Here it is.')).toEqual([]);
  });

  it('held, alone: nothing is left for the reply', async () => {
    expect(await leftForTheReply(['held'], '')).toEqual([]);
  });

  it('one went and one failed: only the failed one is left', async () => {
    expect(await leftForTheReply(['went', 'missed'], 'Both photos.')).toEqual(['missed.png']);
  });
});
