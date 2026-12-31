// A recording the tool has checked goes to ffmpeg by its path; what comes out sits in a private work folder.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { homeDir } from '../../home.js';
import { spawnAuthorized } from './proc.js';

const prefix = () => 'dojo-sound-' + createHash('sha256').update(homeDir()).digest('hex').slice(0,16) + '-';
const workspace = () => fs.promises.mkdtemp(path.join(os.tmpdir(), prefix()));
// After binding the port, only this home owns these workspaces. Skip unrelated folders and links.
export async function sweepRecordings(): Promise<void> {
  for (const item of await fs.promises.readdir(os.tmpdir(), { withFileTypes: true })) {
    if (item.isDirectory() && item.name.startsWith(prefix()) && /^[A-Za-z0-9]{6}$/.test(item.name.slice(prefix().length))) {
      await fs.promises.rm(path.join(os.tmpdir(), item.name), { recursive: true, force: true });
    }
  }
}

export const decodeToWav16kMono = (inPath: string, limit?: AbortSignal) => convert(inPath, false, limit);
export const extractAudioFromVideo = (inPath: string, limit?: AbortSignal) => convert(inPath, true, limit);

async function convert(inPath: string, video: boolean, limit?: AbortSignal) {
  const dir = await workspace();
  const dispose = () => fs.promises.rm(dir, { recursive: true, force: true });
  const outPath = path.join(dir, 'sound.wav');
  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawnAuthorized('ffmpeg', [
        '-y', '-loglevel', 'error',
        '-i', inPath, ...(video ? ['-vn'] : []),
        '-ar', '16000',  // 16 kHz sample rate (Whisper / Moonshine default)
        '-ac', '1',       // mono
        '-c:a', 'pcm_s16le', // signed 16-bit little-endian PCM
        outPath,
      ]);
      limit?.addEventListener('abort', () => { proc.kill('SIGKILL'); reject(new Error('ffmpeg did not finish within the time limit')); }, { once: true });
      let stderr = '';
      proc.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
      proc.on('error', (err) => reject(new Error(`ffmpeg failed to spawn: ${err.message}`)));
      proc.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg${video ? ' video demux' : ''} exited ${code}: ${stderr.slice(0, 400)}`));
      });
    });
    return { path: outPath, blob: await fs.openAsBlob(outPath), dispose };
  } catch (err) {
    await dispose();
    throw err;
  }
}

// Download directly into a unique, private work directory. The caller owns removal after transcription.
export async function spoolRecording(stream: ReadableStream<Uint8Array>, limit: number) {
  const dir = await workspace();
  const file = path.join(dir, 'input');
  const dispose = () => fs.promises.rm(dir, { recursive: true, force: true });
  async function* chunks() {
    let total = 0;
    for await (const value of stream) {
      total += value.byteLength;
      if (total > limit) throw Error(`Audio file is too large. Limit is ${limit / 1024 / 1024} MB.`);
      yield value;
    }
  }
  try {
    await fs.promises.writeFile(file, chunks(), { flag: 'wx', mode: 0o600 });
    return { path: file, blob: await fs.openAsBlob(file), dispose };
  } catch (err) {
    await dispose();
    throw err;
  }
}
