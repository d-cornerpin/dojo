// A finished song or spoken clip is posted on the dashboard and texted back only to whoever asked by iMessage;
// the owner being away texts it to nobody.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const notice = vi.hoisted(() => vi.fn((_opts: { brief: string }) => null));
vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../imessage-bridge.js', async (orig) => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../agent/access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../costs/tracker.js', () => ({ recordCost: vi.fn() }));
vi.mock('../audio-generation.js', () => ({ generateAudio: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessageIfAbsent } from '../../memory/message-store.js';
import { setPresence } from '../presence.js';
import { createGenerationJob, enqueueAudioOrMusicJob } from '../generation-jobs.js';
import { generateAudio } from '../audio-generation.js';
import { deliverDueReplies } from '../../agent/v2/channel-sender.js';
import { freshReplyDb, imessage, replyRows, testDb, AGENT, PERSON } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import * as agentNotice from '../../agent/agent-notice.js';

vi.spyOn(agentNotice, 'postAgentNotice').mockImplementation(notice as never);

const clip = path.join(fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-test-song-')), 'clip.wav');
fs.writeFileSync(clip, 'a short song');

beforeEach(() => {
  freshReplyDb(runMigrations);
  setPresence('away');
  notice.mockClear();
  vi.mocked(generateAudio).mockResolvedValue({ ok: true, filePath: clip, mimeType: 'audio/wav', sizeBytes: 12, durationSeconds: 2, providerId: 'p', inputTokens: 0, outputTokens: 0, latencyMs: 1 } as never);
});

/** Runs one music job to its delivery; `asked` is the request message the job serves. */
async function makeSong(asked: string | null = null): Promise<void> {
  const id = createGenerationJob({ kind: 'music', agentId: AGENT, modelId: 'm', providerId: 'p', prompt: 'a short song' });
  testDb().prepare('UPDATE generation_jobs SET source_message_id = ? WHERE id = ?').run(asked, id);
  await enqueueAudioOrMusicJob(id);
  await deliverDueReplies(Date.now());
}

describe('a finished song is texted only to whoever asked by iMessage', () => {
  it('asked on the dashboard while the owner is away: nothing is texted', async () => {
    await makeSong();
    expect(replyRows()).toEqual([]);
    expect(imessage.sendFile).not.toHaveBeenCalled();
    expect(notice.mock.calls[0][0].brief).toContain('your music was posted in the dashboard, with no caption');
  });

  it('asked by iMessage: the song goes back to the person who asked', async () => {
    insertMessageIfAbsent({ id: 'msg-1', agentId: AGENT, role: 'user', content: 'sing me something', inboundMeta: JSON.stringify({ channel: 'imessage', sender: PERSON }) });
    await makeSong('msg-1');
    expect(imessage.sendFile).toHaveBeenCalledWith(PERSON, expect.stringContaining(path.join('.dojo', 'uploads', AGENT, 'music-')));
    expect(replyRows()).toMatchObject([{ outcome: 'delivered' }]);
    expect(notice.mock.calls[0][0].brief).toContain('posted in the dashboard and is being texted to the person who asked by iMessage');
  });
});
