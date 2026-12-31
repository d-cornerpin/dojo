import { held, hold } from '../agent/idle-close.js';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { Agent } from 'undici';
import { createLogger } from '../logger.js';
import { wavToFloat32 } from './wav.js';
import {
  WHISPER_MODELS,
  ensureWhisperModel,
  isWhisperInstalled,
  whisperPath,
  type WhisperSize,
  MOONSHINE_MODEL_ID,
  ensureMoonshineFiles,
  isMoonshineFullyDownloaded,
  moonshineLocalDir,
} from './model-manager.js';

const logger = createLogger('voice-stt');

// Engine selection: `voice.stt_model` is 'moonshine-base' (default, no native deps) or a WhisperSize
// (Whisper.cpp via the local whisper-server binary).

export const DEFAULT_STT_MODEL_KEY = 'moonshine-base' as const;

export type SttEngineKind = 'moonshine' | 'whisper';

export interface ParsedSttModel {
  kind: SttEngineKind;
  /** For moonshine: 'base'. For whisper: the WhisperSize string. */
  size: string;
}

export function parseSttModelKey(key: string): ParsedSttModel {
  if (key === 'moonshine-base') return { kind: 'moonshine', size: 'base' };
  if ((Object.keys(WHISPER_MODELS) as WhisperSize[]).includes(key as WhisperSize)) {
    return { kind: 'whisper', size: key };
  }
  // Unknown values fall back to the default.
  return { kind: 'moonshine', size: 'base' };
}

interface SttEngine {
  readonly key: string;
  load(): Promise<void>;
  transcribeBuffer(audio: Buffer | Blob, options?: { language?: string; mime?: string; signal?: AbortSignal }): Promise<{ text: string; durationMs: number }>;
  dispose(): Promise<void>;
}

// Whisper engine: a local whisper-server child process (spawn, free port, TCP poll, multipart POST, backoff).

const WHISPER_SERVER_BINARY = '/opt/homebrew/bin/whisper-server';
// whisper-server answers only when it has every word, and fetch by itself gives up after five minutes of silence.
const untilAnswered = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

export function isWhisperBinaryAvailable(): boolean {
  return fs.existsSync(WHISPER_SERVER_BINARY);
}

interface WhisperServerHandle {
  process: ChildProcess;
  port: number;
}

const children = new Set<ChildProcess>();
function stopChildren(): void {
  for (const child of children) child.kill('SIGKILL');
}
function forgetChild(child: ChildProcess): void {
  if (children.delete(child) && !children.size) process.off('exit', stopChildren);
}

class WhisperEngine implements SttEngine {
  readonly key: string;
  private modelSize: WhisperSize;
  private server: WhisperServerHandle | null = null;
  private loading: Promise<void> | null = null;
  private restartAttempts = 0;
  private lastRestartAt = 0;
  private disposed = false;
  private child: ChildProcess | null = null;

  constructor(modelSize: WhisperSize) {
    this.modelSize = modelSize;
    this.key = modelSize;
  }

  async load(): Promise<void> {
    if (this.disposed) throw new Error('WhisperEngine: load called after dispose');
    if (this.server) return;
    // One reload at a time: after a crash `this.server` is null for everyone, and parallel respawns
    // would orphan the earlier child.
    if (!this.loading) this.loading = this.doLoad().finally(() => { this.loading = null; });
    return this.loading;
  }

  private async doLoad(): Promise<void> {
    if (!isWhisperBinaryAvailable()) {
      throw new Error(
        `whisper-server not found at ${WHISPER_SERVER_BINARY}. Install via: brew install whisper-cpp`,
      );
    }
    if (!isWhisperInstalled(this.modelSize)) {
      logger.info('Whisper model missing; downloading before server start', { modelSize: this.modelSize });
      const { broadcast } = await import('../gateway/ws.js');
      await ensureWhisperModel(this.modelSize, (p) => {
        broadcast({
          type: 'voice:model_download',
          data: {
            kind: 'whisper',
            modelId: this.modelSize,
            bytesDownloaded: p.bytesDownloaded,
            bytesTotal: p.bytesTotal,
          },
        });
      });
      broadcast({
        type: 'voice:model_download',
        data: { kind: 'whisper', modelId: this.modelSize, bytesDownloaded: 1, bytesTotal: 1 },
      });
    }
    const server = await this.spawnServer();
    if (this.disposed) throw new Error('WhisperEngine: disposed while starting');
    this.server = server;
  }

  private async spawnServer(): Promise<WhisperServerHandle> {
    const modelPath = whisperPath(this.modelSize);
    const port = await pickFreePort();
    if (this.disposed) throw new Error('WhisperEngine: disposed before spawn');
    logger.info('Spawning whisper-server', { modelPath, port });
    const proc = spawn(
      WHISPER_SERVER_BINARY,
      [
        '-m', modelPath,
        '--host', '127.0.0.1',
        '--port', String(port),
        '-t', String(Math.max(1, Math.floor(os.cpus().length / 2))),
        '--inference-path', '/inference',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    this.child = proc;
    if (!children.size) process.once('exit', stopChildren);
    children.add(proc);
    proc.once('close', () => forgetChild(proc)); // also covers failure to spawn
    // Output on either stream is the boot-progress signal waitForServerReady re-arms on.
    proc.stdout?.on('data', (chunk: Buffer) => {
      noteWhisperBootOutput();
      const line = chunk.toString().trim();
      if (line) logger.debug('whisper-server stdout', { line });
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      noteWhisperBootOutput();
      const line = chunk.toString().trim();
      if (line) logger.debug('whisper-server stderr', { line });
    });
    proc.on('exit', (code, signal) => {
      forgetChild(proc);
      if (this.child === proc) this.child = null;
      logger[this.disposed ? 'info' : 'warn']('whisper-server exited', { code, signal });
      if (this.disposed) return;
      if (this.server && this.server.process === proc) {
        this.server = null;
        void this.maybeRestart();
      }
    });
    // A child that cannot start says so on 'error'; unheard, that event ends the whole server.
    const gone = new Promise<never>((_, reject) => {
      proc.on('error', (err) => reject(new Error(`whisper-server could not start: ${err.message}`)));
      proc.on('exit', (code, signal) => reject(new Error(`whisper-server ended before it was ready (${code ?? signal})`)));
    });
    try {
      await Promise.race([waitForServerReady(port), gone]);
    } catch (err) {
      // The child is alive and unreferenced (this.server is still null): kill it before rethrowing,
      // or it keeps its port while the next load() spawns another.
      if (!this.disposed) proc.kill('SIGKILL');
      throw err;
    }
    logger.info('whisper-server ready', { port, modelSize: this.modelSize });
    return { process: proc, port };
  }

  private maybeRestart(): void {
    if (this.disposed) return;
    const now = Date.now();
    if (now - this.lastRestartAt > 60_000) this.restartAttempts = 0;
    this.lastRestartAt = now;
    if (this.restartAttempts >= 5) {
      logger.error('whisper-server crashed too many times; giving up auto-restart');
      return;
    }
    this.restartAttempts++;
    const delay = Math.min(30_000, 1000 * 2 ** this.restartAttempts);
    logger.info('Scheduling whisper-server restart', { attempt: this.restartAttempts, delayMs: delay });
    setTimeout(() => {
      if (this.disposed) return;
      // The one start there is: a transcription that asked first shares it, one that asks later waits on it.
      this.load().catch((err) => {
        logger.error('whisper-server restart failed', { error: String(err) });
      });
    }, delay);
  }

  async transcribeBuffer(audio: Buffer | Blob, options: { language?: string; mime?: string; signal?: AbortSignal } = {}): Promise<{ text: string; durationMs: number }> {
    await this.load();
    if (!this.server) throw new Error('whisper-server not running');
    const start = Date.now();
    const form = new FormData();
    const blob = Buffer.isBuffer(audio) ? new Blob([audio], { type: options.mime ?? 'audio/wav' })
      : audio.slice(0, audio.size, options.mime ?? 'audio/wav');
    form.append('file', blob, 'utterance.wav');
    form.append('response_format', 'json');
    if (options.language) form.append('language', options.language);
    form.append('temperature', '0.0');
    const res = await fetch(`http://127.0.0.1:${this.server.port}/inference`, {
      method: 'POST', body: form, signal: options.signal, redirect: 'error', // Never hold a replay copy of a disk recording.
      ...(options.signal ? { dispatcher: untilAnswered } : {}),   // the caller's signal is the limit
    } as RequestInit);
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`whisper inference failed: ${res.status} ${errText}`);
    }
    const json = (await res.json()) as { text?: string };
    const text = (json.text ?? '').trim();
    return { text, durationMs: Date.now() - start };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const child = this.child;
    if (!child) return;
    this.server = null;
    await new Promise<void>((resolve) => {
      // `killed` flips when the signal is sent, not when the child dies: decide "still running" from the
      // exit state (null until it terminates) or a SIGTERM-ignoring child is orphaned.
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
        }
        resolve();
      }, 2000);
      timer.unref?.();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }
}

// Moonshine engine: an in-process transformers.js ASR pipeline. Files are downloaded into MOONSHINE_CACHE_DIR
// by ensureMoonshineFiles (the transformers cache layer is bypassed, see model-manager.ts ensureModelFiles).
// The absolute model dir goes straight to pipeline().

type TransformersPipeline = {
  (audio: Float32Array | { array: Float32Array; sampling_rate: number }, options?: Record<string, unknown>): Promise<{ text: string }>;
  dispose?: () => Promise<void>;
};

class MoonshineEngine implements SttEngine {
  readonly key = 'moonshine-base';
  private pipelinePromise: Promise<TransformersPipeline> | null = null;
  private disposed = false;

  async load(): Promise<void> {
    if (this.disposed) throw new Error('MoonshineEngine: load called after dispose');
    if (this.pipelinePromise) {
      await this.pipelinePromise;
      return;
    }
    if (!isMoonshineFullyDownloaded()) {
      logger.info('Moonshine files missing; downloading direct (bypassing transformers cache layer)');
      const { broadcast } = await import('../gateway/ws.js');
      await ensureMoonshineFiles((p) => {
        broadcast({
          type: 'voice:model_download',
          data: {
            kind: 'moonshine',
            modelId: MOONSHINE_MODEL_ID,
            bytesDownloaded: p.bytesDownloaded,
            bytesTotal: p.bytesTotal,
          },
        });
      });
      broadcast({
        type: 'voice:model_download',
        data: { kind: 'moonshine', modelId: MOONSHINE_MODEL_ID, bytesDownloaded: 1, bytesTotal: 1 },
      });
    }
    logger.info('Loading Moonshine ASR pipeline', { localDir: moonshineLocalDir() });
    this.pipelinePromise = (async () => {
      const { pipeline } = await import('@huggingface/transformers');
      const pipe = await pipeline(
        'automatic-speech-recognition',
        moonshineLocalDir(),
        // q8 = int8 quantized, matching the `_quantized.onnx` files in the manifest.
        { dtype: 'q8' },
      );
      logger.info('Moonshine ASR pipeline ready');
      return pipe as unknown as TransformersPipeline;
    })();
    await this.pipelinePromise;
  }

  async transcribeBuffer(audio: Buffer | Blob, options: { signal?: AbortSignal } = {}): Promise<{ text: string; durationMs: number }> {
    await this.load();
    if (!this.pipelinePromise) throw new Error('moonshine pipeline not ready');
    const pipe = await this.pipelinePromise;
    const start = Date.now();
    // The voice WS passes a WAV-wrapped 16 kHz mono Float32 buffer (see pcmFloatToWav); Moonshine needs
    // the raw PCM samples.
    // One allocation. A Blob's arrayBuffer would hold both the pieces and their join.
    if (!Buffer.isBuffer(audio)) {
      const whole = Buffer.allocUnsafe(audio.size);
      let at = 0;
      for await (const piece of audio.stream()) { whole.set(piece, at); at += piece.length; }
      if (at !== whole.length) throw Error('The recording changed while reading it.');
      audio = whole;
    }
    const pcm = wavToFloat32(audio);
    // At most 30 s at a time, in pieces of about equal length cut at a quiet 20 ms: the library allows 6 tokens
    // per WHOLE second of a piece, so a short last piece would lose its words.
    const pieces: string[] = [];
    for (let at = 0; at < pcm.length;) {
      options.signal?.throwIfAborted();
      const left = pcm.length - at;
      const size = Math.floor(left / Math.ceil(left / (30 * 16000)));
      let end = at + size;
      if (size < left) {
        let quiet = Infinity;
        for (let i = end - 320; i >= at + size - 2 * 16000; i -= 320) {
          let energy = 0;
          for (let j = i; j < i + 320; j++) energy += pcm[j] ** 2;
          if (energy < quiet) { quiet = energy; end = i + 160; }
        }
      }
      const out = await pipe(pcm.subarray(at, end));
      if (out.text?.trim()) pieces.push(out.text.trim());
      at = end;
    }
    return { text: pieces.join(' '), durationMs: Date.now() - start };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const p = this.pipelinePromise;
    this.pipelinePromise = null;
    if (!p) return;
    const pipe = await p;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([pipe.dispose?.(), new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(Error('Moonshine disposal timed out')), 5000);
        timeout.unref?.();
      })]);
    } finally { clearTimeout(timeout); }
  }
}

const engines = new Map<string, Promise<SttEngine>>();
const claims = new WeakMap<AbortSignal, () => void>();

async function createEngine(parsed: ParsedSttModel): Promise<SttEngine> {
  const engine = parsed.kind === 'moonshine' ? new MoonshineEngine() : new WhisperEngine(parsed.size as WhisperSize);
  await engine.load();
  return engine;
}

function recognize<T>(model: string, session: AbortSignal | undefined, run: (engine: SttEngine) => Promise<T>): Promise<T> {
  const parsed = parseSttModelKey(model);
  const key = parsed.kind === 'moonshine' ? DEFAULT_STT_MODEL_KEY : parsed.size;
  const close = async () => {
    const last = engines.get(key);
    engines.delete(key);
    if (last) await (await last).dispose();
  };
  // Change the session's claim in request order, even when two loads finish in reverse.
  const job = held(key, 120_000, close, async () => {
    let engine = engines.get(key);
    if (!engine) {
      const loading = createEngine(parsed);
      engines.set(key, loading);
      loading.catch(() => { if (engines.get(key) === loading) engines.delete(key); });
      engine = loading;
    }
    return run(await engine);
  });
  if (session && !session.aborted) {
    const previous = claims.get(session);
    if (previous) {
      session.removeEventListener('abort', previous);
      previous();
    }
    const release = hold(key, 120_000, close);
    claims.set(session, release);
    session.addEventListener('abort', release, { once: true });
  }
  return job;
}

export async function ensureSttReady(modelKey: string = DEFAULT_STT_MODEL_KEY, session?: AbortSignal): Promise<void> {
  await recognize(modelKey, session, engine => engine.load());
}

export function transcribeBuffer(
  audio: Buffer | Blob,
  options: { modelKey?: string; language?: string; mime?: string; session?: AbortSignal; signal?: AbortSignal } = {},
): Promise<{ text: string; durationMs: number }> {
  return recognize(options.modelKey ?? DEFAULT_STT_MODEL_KEY, options.session,
    engine => engine.transcribeBuffer(audio, { language: options.language, mime: options.mime, signal: options.signal }));
}

async function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (typeof addr === 'object' && addr) {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('no address')));
      }
    });
    srv.on('error', reject);
  });
}

// Boot bounds: the wait gives up when the server has been silent for WHISPER_BOOT_QUIET_MS, or at the
// ceiling, which does not re-arm. The ceiling is generous because a first-run load off a slow disk is slow.
const WHISPER_BOOT_QUIET_MS = 60_000;
const WHISPER_BOOT_CEILING_MS = 10 * 60_000;

function probeTcp(port: number, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch { /* ignore */ }
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, '127.0.0.1');
  });
}

// A slow boot is not a failed boot: the wait polls the TCP port but re-arms its quiet window each time
// whisper-server writes output (see noteWhisperBootOutput), while the ceiling stays fixed so a wedged
// binary is still given up on.
let lastWhisperBootOutputAt = 0;

/** Called for every chunk whisper-server writes while booting. */
function noteWhisperBootOutput(): void {
  lastWhisperBootOutputAt = Date.now();
}

async function waitForServerReady(
  port: number,
  quietMs = WHISPER_BOOT_QUIET_MS,
  ceilingMs = WHISPER_BOOT_CEILING_MS,
): Promise<void> {
  const start = Date.now();
  // A boot that has not printed yet still gets its first full window.
  lastWhisperBootOutputAt = start;
  for (;;) {
    if (await probeTcp(port)) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 2000);
        const res = await fetch(`http://127.0.0.1:${port}/`, { signal: ctrl.signal }).catch(() => null);
        clearTimeout(timer);
        if (res && res.status >= 200 && res.status < 500) return;
      } catch { /* keep polling */ }
    }
    const quietFor = Date.now() - lastWhisperBootOutputAt;
    const aliveFor = Date.now() - start;
    if (aliveFor >= ceilingMs) {
      throw new Error(
        `whisper-server did not become ready on port ${port} within its ${Math.round(ceilingMs / 1000)}s ceiling`,
      );
    }
    if (quietFor >= quietMs) {
      // Report what was observed: the server went quiet, not merely that it was slow.
      throw new Error(
        `whisper-server stopped reporting progress for ${Math.round(quietFor / 1000)}s while starting on port ${port}`,
      );
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

export { pcmFloatToWav } from './wav.js';
