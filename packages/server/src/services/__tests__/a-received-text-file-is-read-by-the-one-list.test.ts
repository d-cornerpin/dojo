import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { saveReceivedAttachment } from '../safe-attachment-name.js';
import { getFileCategory, agentUploadDir } from '../../gateway/upload-store.js';

describe('a received file is classified and saved by the upload store', () => {
  it('reads a .log file as text', () => {
    expect(getFileCategory('', 'server.log')).toBe('text');
  });

  it('saves a sound in the agent upload folder and names transcribe_audio', () => {
    const { outPath, hint } = saveReceivedAttachment('agent-a', 'note.m4a', Buffer.from('x'));
    expect(path.dirname(outPath)).toBe(agentUploadDir('agent-a'));
    expect(hint).toContain('transcribe_audio');
  });

  it('names show_to_user for a picture', () => {
    expect(saveReceivedAttachment('agent-a', 'shot.png', Buffer.from('x')).hint).toContain('show_to_user');
  });
});
