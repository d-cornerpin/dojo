import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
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

  it('keeps an earlier file of the same name: the new one takes the next free name', () => {
    const first = saveReceivedAttachment('agent-b', 'invoice.pdf', Buffer.from('one')).outPath;
    const second = saveReceivedAttachment('agent-b', 'invoice.pdf', Buffer.from('two')).outPath;
    expect(path.basename(second)).toBe('invoice-2.pdf');
    expect(fs.readFileSync(first, 'utf-8')).toBe('one');
  });

  it('names show_to_user for a picture', () => {
    expect(saveReceivedAttachment('agent-a', 'shot.png', Buffer.from('x')).hint).toContain('show_to_user');
  });
});
