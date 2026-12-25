// The local speech program is there but cannot run: the request for it fails with the reason, and the server goes on.
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';

vi.mock('node:fs', async () => {
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  return { ...fs, default: { ...(fs.default as object), existsSync: () => true } };
});
vi.mock('node:child_process', () => ({
  spawn: () => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
    setTimeout(() => child.emit('error', new Error('spawn EACCES')), 5);
    return child;
  },
}));
vi.mock('../model-manager.js', async (orig) => ({ ...(await orig<object>()), isWhisperInstalled: () => true }));

const { ensureSttReady } = await import('../stt-service.js');

describe('a speech program that cannot start', () => {
  it('fails the request with the reason', async () => {
    await expect(ensureSttReady('base.en')).rejects.toThrow('whisper-server could not start: spawn EACCES');
  });
});
