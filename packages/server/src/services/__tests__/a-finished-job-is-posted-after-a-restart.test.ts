// A job that succeeded but never reached the chat is posted at the next boot, once, without a new render.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/agent-notice.js', () => ({ postAgentNotice: vi.fn() }));
vi.mock('../../agent/effects/fs.js', async () => ({ ...(await import('node:fs')) }));

const dojo = await scratchDojo('missed-media', { 'made.wav': 'RIFF', 'seen.wav': 'RIFF' });

describe('a finished job is posted after a restart', () => {
  it('posts the one that never reached the chat, and only once', async () => {
    const { getDb } = await import('../../db/connection.js');
    const { deliverMedia, postMissedMedia } = await import('../media-delivery.js');
    const home = process.env.DOJO_HOME!;
    const add = getDb().prepare(`INSERT INTO generation_jobs (id, kind, agent_id, model_id, provider_id, prompt, status, asset_path, finished_at, updated_at)
      VALUES (?, 'audio', ?, 'm', 'p', 'hello', 'succeeded', ?, datetime('now'), datetime('now'))`);
    add.run('gen_missed000001', MAIN, path.join(home, 'made.wav'));
    add.run('gen_posted000002', MAIN, path.join(home, 'seen.wav'));
    await deliverMedia({ kind: 'audio', agentId: MAIN, jobId: 'gen_posted000002', title: null,
      files: [{ filePath: path.join(home, 'seen.wav'), mimeType: 'audio/wav', sizeBytes: 4 }], conversationId: null, requestMessageId: null });

    await postMissedMedia();
    await postMissedMedia();

    const posts = getDb().prepare("SELECT id, attachments FROM messages WHERE agent_id = ? AND role = 'assistant' ORDER BY id").all(MAIN) as Array<{ id: string; attachments: string }>;
    expect(posts.map((p) => p.id)).toEqual(['media_gen_missed000001', 'media_gen_posted000002']);
    expect(fs.existsSync(JSON.parse(posts[0].attachments)[0].path)).toBe(true);
    void dojo;
  });

  it('posts every picture of a job that saved several, in order, in one message', async () => {
    const { getDb } = await import('../../db/connection.js');
    const { postMissedMedia } = await import('../media-delivery.js');
    const home = process.env.DOJO_HOME!;
    for (const name of ['layers-10.png', 'layers-2.png', 'layers-1.png', 'layersx-1.png']) fs.writeFileSync(path.join(home, name), name);
    getDb().prepare(`INSERT INTO generation_jobs (id, kind, agent_id, model_id, provider_id, prompt, status, asset_path, finished_at, updated_at)
      VALUES ('gen_layers000003', 'image', ?, 'm', 'p', 'hello', 'succeeded', ?, datetime('now'), datetime('now'))`).run(MAIN, path.join(home, 'layers-1.png'));

    await postMissedMedia();

    const post = getDb().prepare("SELECT attachments FROM messages WHERE id = 'media_gen_layers000003'").get() as { attachments: string };
    expect((JSON.parse(post.attachments) as Array<{ path: string }>).map((a) => fs.readFileSync(a.path, 'utf-8')))
      .toEqual(['layers-1.png', 'layers-2.png', 'layers-10.png']);
  });

  it('posts nothing and tells nobody when the picture file is gone', async () => {
    const { getDb } = await import('../../db/connection.js');
    const { postMissedMedia } = await import('../media-delivery.js');
    const { postAgentNotice } = await import('../../agent/agent-notice.js');
    vi.mocked(postAgentNotice).mockClear();
    getDb().prepare(`INSERT INTO generation_jobs (id, kind, agent_id, model_id, provider_id, prompt, status, asset_path, finished_at, updated_at)
      VALUES ('gen_gone00000004', 'image', ?, 'm', 'p', 'hello', 'succeeded', ?, datetime('now'), datetime('now'))`).run(MAIN, path.join(process.env.DOJO_HOME!, 'gone-1.png'));

    await postMissedMedia();

    expect(getDb().prepare("SELECT id FROM messages WHERE id = 'media_gen_gone00000004'").get()).toBeUndefined();
    expect(postAgentNotice).not.toHaveBeenCalled();
  });
});
