// A sound or video clip shown in the chat carries its media type, which is what picks the player.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, run } = await scratchDojo('show-clip', { 'clip.m4a': 'sound', 'clip.mkv': 'video' });
const { drainPendingAttachmentsWithCaptions } = await import('../../pending-attachments.js');

describe('show_to_user with clips', () => {
  it('queues them as audio and video, not as unknown files', async () => {
    fs.mkdirSync(path.join(home, '.dojo'), { recursive: true });
    await run(MAIN, 'show_to_user', { file_paths: [path.join(home, 'clip.m4a'), path.join(home, 'clip.mkv')] });
    expect(drainPendingAttachmentsWithCaptions(MAIN).attachments.map((a) => a.mimeType)).toEqual(['audio/mp4', 'video/x-matroska']);
  });
});
