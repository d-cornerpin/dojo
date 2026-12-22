import { KokoroTTS } from 'kokoro-js';
import { AutoTokenizer, Tensor, env as transformersEnv } from '@huggingface/transformers';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../logger.js';
import { KOKORO_MODEL_ID, KOKORO_CACHE_DIR, ensureKokoroFiles, isKokoroFullyDownloaded, kokoroLocalDir } from './model-manager.js';
import { listCustomVoices, installCustomVoicePatch } from './custom-voices.js';

const logger = createLogger('voice-tts');

// Keep the transformers cache under ~/.dojo/voice/kokoro/ (not node_modules, which npm install wipes) so the
// dashboard can tell whether the model is on disk. Must be set before the first from_pretrained call.
try {
  fs.mkdirSync(KOKORO_CACHE_DIR, { recursive: true });
  // Serve the Kokoro files from disk ourselves (model-manager.ensureKokoroFiles downloads them): with a local
  // model root and remote models off, transformers takes its local-file branch and never touches the cache
  // layer, which throws "Unable to get model file path or buffer."
  const env = transformersEnv as {
    cacheDir?: string;
    localModelPath?: string;
    allowRemoteModels?: boolean;
  };
  env.cacheDir = KOKORO_CACHE_DIR;
  env.localModelPath = KOKORO_CACHE_DIR;
  env.allowRemoteModels = false;
  migrateLegacyKokoroCache();
} catch (err) {
  logger.warn('Failed to configure Kokoro env; loads may fail', {
    error: err instanceof Error ? err.message : String(err),
  });
}

/** Move a Kokoro cache left in the old node_modules location to the pinned location, once. */
function migrateLegacyKokoroCache(): void {
  // Walk up from this file to the repo root. fileURLToPath, never new URL().pathname: the latter stays
  // percent-encoded, so an install path containing a space would silently find nothing.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(here, '../../../..');
  const legacyRoot = path.join(repoRoot, 'node_modules/@huggingface/transformers/.cache');
  const legacyKokoro = path.join(legacyRoot, 'onnx-community/Kokoro-82M-v1.0-ONNX');
  const newKokoro = path.join(KOKORO_CACHE_DIR, 'onnx-community/Kokoro-82M-v1.0-ONNX');
  try {
    if (!fs.existsSync(legacyKokoro)) return;
    if (fs.existsSync(newKokoro)) return; // already migrated
    fs.mkdirSync(path.dirname(newKokoro), { recursive: true });
    fs.renameSync(legacyKokoro, newKokoro);
    logger.info('Migrated legacy Kokoro cache out of node_modules', { from: legacyKokoro, to: newKokoro });
  } catch (err) {
    // A rename across filesystems can fail (EXDEV); the model then re-downloads, which is acceptable.
    logger.warn('Kokoro cache migration failed (non-fatal)', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export const DEFAULT_VOICE = 'am_michael';

export type LoadProgress = {
  stage: string;
  /** 0-100 percent for the file currently downloading. */
  progress: number;
  /** Bytes downloaded for the current file, if transformers reports it. */
  loaded?: number;
  /** Total bytes for the current file, if known. */
  total?: number;
};
export type LoadProgressCallback = (p: LoadProgress) => void;

let modelPromise: Promise<KokoroTTS> | null = null;

// One small program: open the session once, answer ready (or its error), then answer each request with the
// waveform samples or its error. It dies with the server: SIGKILL on disconnect. The replies go through
// process.send with a callback, so a closed channel passes the error to the callback instead of throwing.
const MODEL_CHILD_SOURCE = `
// With -e there is no script path in argv, so the two parameters start at argv[1].
const [ortPath, modelPath] = process.argv.slice(1);
const { Tensor, InferenceSession } = require(ortPath);
const reply = (msg) => { try { process.send(msg, () => {}); } catch { process.exit(0); } };
let session;
InferenceSession.create(modelPath).then(
  (s) => { session = s; reply({ ready: true }); },
  (err) => { reply({ loadError: String((err && err.message) || err) }); process.exit(1); }
);
process.on('message', (req) => {
  // The feeds arrived as plain {type, data, dims}; the run wants real tensors.
  const feeds = {};
  for (const name of Object.keys(req.feeds)) {
    const f = req.feeds[name];
    feeds[name] = new Tensor(f.type, f.data, f.dims);
  }
  session.run(feeds).then(
    (out) => reply({ id: req.id, samples: out.waveform.data }),
    (err) => reply({ id: req.id, error: String((err && err.message) || err) })
  );
});
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
`;

/**
 * The model runs in its own process: onnxruntime-node runs the session synchronously inside its `run` (a
 * sentence freezes the whole server behind it), and a worker thread shares one constructor across threads
 * with the server's own onnxruntime models, which crashes the process. A failed run rejects its own call;
 * the child ending rejects every waiting call and runs `onGone`, so the next sentence starts a new child.
 */
function startModelProcess(onGone: (reason: string) => void): Promise<(inputs: Record<string, Tensor>) => Promise<{ waveform: Tensor }>> {
  return new Promise((resolve, reject) => {
    const ortPath = createRequire(import.meta.url).resolve('onnxruntime-node');
    const child = spawn(process.execPath, ['-e', MODEL_CHILD_SOURCE, ortPath, path.join(kokoroLocalDir(), 'onnx', 'model_quantized.onnx')], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      serialization: 'advanced',
    });
    child.unref();
    child.channel?.unref();
    const waiting = new Map<number, { resolve: (s: Float32Array) => void; reject: (e: Error) => void }>();
    let nextId = 0;
    let state: 'loading' | 'ready' | 'gone' = 'loading';
    const ended = (reason: string) => {
      if (state === 'gone') return;
      const wasReady = state === 'ready';
      state = 'gone';
      const err = new Error(`the local voice process ended (${reason})`);
      for (const p of waiting.values()) p.reject(err);
      waiting.clear();
      if (wasReady) onGone(reason);
      else reject(err);
    };
    child.once('error', (err) => ended(err.message));
    child.once('close', (code, signal) => ended(signal ?? `code ${code}`));
    child.on('message', (msg: { ready?: boolean; loadError?: string; id?: number; samples?: Float32Array; error?: string }) => {
      if (msg.ready) {
        state = 'ready';
        resolve((inputs) => new Promise((res, rej) => {
          const id = nextId++;
          const feeds: Record<string, { type: string; data: Tensor['data']; dims: number[] }> = {};
          for (const [name, t] of Object.entries(inputs)) feeds[name] = { type: t.type, data: t.data, dims: t.dims };
          waiting.set(id, { resolve: (s) => res({ waveform: new Tensor('float32', s, [1, s.length]) }), reject: rej });
          child.send({ id, feeds }, (err) => {
            // Only when the channel itself failed: on success the callback fires with no error.
            if (err && waiting.delete(id)) rej(new Error(`sending to the local voice process failed: ${err.message}`));
          });
        }));
        return;
      }
      if (msg.loadError) {
        if (state === 'loading') reject(new Error(msg.loadError));
        state = 'gone';
        child.kill('SIGKILL');
        return;
      }
      if (msg.id === undefined) return;
      const p = waiting.get(msg.id);
      if (!p) return;
      waiting.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error));
      else if (msg.samples) p.resolve(msg.samples);
      else p.reject(new Error('the local voice process answered a request without samples'));
    });
  });
}

/** Load and cache the Kokoro model; `onProgress` is honored only on the first call. */
export function loadKokoro(onProgress?: LoadProgressCallback): Promise<KokoroTTS> {
  if (modelPromise) return modelPromise;
  logger.info('Loading Kokoro model', { modelId: KOKORO_MODEL_ID });

  const promise = (async () => {
    // Download every required file first: with remote models off, a missing file would crash
    // from_pretrained rather than fall back to a fetch. Idempotent.
    if (!isKokoroFullyDownloaded()) {
      logger.info('Kokoro files missing; downloading direct (bypassing transformers cache layer)');
      await ensureKokoroFiles((p) => {
        if (onProgress) {
          const pct = p.bytesTotal > 0 ? (p.bytesDownloaded / p.bytesTotal) * 100 : 0;
          onProgress({
            stage: 'kokoro',
            progress: pct,
            loaded: p.bytesDownloaded,
            total: p.bytesTotal,
          });
        }
      });
    }
    // The tokenizer and voice rules stay here; only the model run moves to the child.
    const tokenizer = await AutoTokenizer.from_pretrained(KOKORO_MODEL_ID);
    const model = await startModelProcess((reason) => {
      logger.warn('Local voice process ended; the next sentence starts a new one', { reason });
      if (modelPromise === promise) modelPromise = null;
    });
    const tts = new KokoroTTS(model as never, tokenizer);
    // Teach the instance about imported custom voicepacks; built-in voices keep their original path.
    await installCustomVoicePatch(tts);
    return tts;
  })();
  modelPromise = promise;
  // Drop a rejected promise so the next call retries instead of replaying the first failure forever.
  promise.catch((err) => {
    logger.warn('Kokoro load rejected: clearing cached promise so retry works', {
      error: err instanceof Error ? err.message : String(err),
    });
    if (modelPromise === promise) modelPromise = null;
  });
  return modelPromise;
}

export function isKokoroLoaded(): boolean {
  return modelPromise !== null;
}

export function listVoices(): Array<{ id: string; name: string; language: string; gender: string; custom?: boolean }> {
  // Mirror of the voice table in node_modules/kokoro-js/dist/kokoro.js (avoids forcing a model load); keep in sync.
  const voices: Record<string, { name: string; language: string; gender: string }> = {
    af_heart: { name: 'Heart', language: 'en-us', gender: 'Female' },
    af_alloy: { name: 'Alloy', language: 'en-us', gender: 'Female' },
    af_aoede: { name: 'Aoede', language: 'en-us', gender: 'Female' },
    af_bella: { name: 'Bella', language: 'en-us', gender: 'Female' },
    af_jessica: { name: 'Jessica', language: 'en-us', gender: 'Female' },
    af_kore: { name: 'Kore', language: 'en-us', gender: 'Female' },
    af_nicole: { name: 'Nicole', language: 'en-us', gender: 'Female' },
    af_nova: { name: 'Nova', language: 'en-us', gender: 'Female' },
    af_river: { name: 'River', language: 'en-us', gender: 'Female' },
    af_sarah: { name: 'Sarah', language: 'en-us', gender: 'Female' },
    af_sky: { name: 'Sky', language: 'en-us', gender: 'Female' },
    am_adam: { name: 'Adam', language: 'en-us', gender: 'Male' },
    am_echo: { name: 'Echo', language: 'en-us', gender: 'Male' },
    am_eric: { name: 'Eric', language: 'en-us', gender: 'Male' },
    am_fenrir: { name: 'Fenrir', language: 'en-us', gender: 'Male' },
    am_liam: { name: 'Liam', language: 'en-us', gender: 'Male' },
    am_michael: { name: 'Michael', language: 'en-us', gender: 'Male' },
    am_onyx: { name: 'Onyx', language: 'en-us', gender: 'Male' },
    am_puck: { name: 'Puck', language: 'en-us', gender: 'Male' },
    am_santa: { name: 'Santa', language: 'en-us', gender: 'Male' },
    bf_emma: { name: 'Emma', language: 'en-gb', gender: 'Female' },
    bf_isabella: { name: 'Isabella', language: 'en-gb', gender: 'Female' },
    bm_george: { name: 'George', language: 'en-gb', gender: 'Male' },
    bm_lewis: { name: 'Lewis', language: 'en-gb', gender: 'Male' },
    bf_alice: { name: 'Alice', language: 'en-gb', gender: 'Female' },
    bf_lily: { name: 'Lily', language: 'en-gb', gender: 'Female' },
    bm_daniel: { name: 'Daniel', language: 'en-gb', gender: 'Male' },
    bm_fable: { name: 'Fable', language: 'en-gb', gender: 'Male' },
  };
  const builtIns = Object.entries(voices).map(([id, v]) => ({ id, ...v }));
  const customs = listCustomVoices().map((v) => ({
    id: v.id,
    name: v.name,
    language: v.language,
    gender: v.gender,
    custom: true as const,
  }));
  return [...builtIns, ...customs];
}

/** One-shot synthesis. Returns a WAV buffer. */
export async function synthesizeOnce(
  text: string,
  voice: string = DEFAULT_VOICE,
  speed = 1,
): Promise<{ wav: Buffer; pcm: Float32Array; sampleRate: number }> {
  const tts = await loadKokoro();
  const audio = await tts.generate(text, { voice: voice as keyof typeof tts.voices, speed });
  const wav = Buffer.from(audio.toWav());
  return { wav, pcm: audio.audio, sampleRate: audio.sampling_rate };
}

export interface TtsChunk {
  text: string;
  pcm: Float32Array;
  sampleRate: number;
}

/**
 * Producer/consumer queue of pre-split clauses. The kokoro-js sentence splitter makes first audio wait for a
 * full sentence; here the caller pushes ready clauses and synthesizeClauseStream synthesizes one at a time.
 * The surface mirrors TextSplitterStream so call sites only swap the queue.
 */
export class ClauseQueue {
  private items: string[] = [];
  private resolver: (() => void) | null = null;
  private closed = false;

  push(...clauses: string[]): void {
    for (const c of clauses) {
      const trimmed = c.trim();
      if (trimmed.length > 0) this.items.push(trimmed);
    }
    if (this.resolver) {
      this.resolver();
      this.resolver = null;
    }
  }

  /** Idempotent close. Wakes any pending iterator so it terminates. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.resolver) {
      this.resolver();
      this.resolver = null;
    }
  }

  /** No-op for compatibility with kokoro-js's TextSplitterStream API. */
  flush(): void { /* clauses are flushed at push time */ }

  async *[Symbol.asyncIterator](): AsyncGenerator<string, void, void> {
    while (true) {
      if (this.items.length > 0) {
        const next = this.items.shift();
        if (next !== undefined) yield next;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((resolve) => { this.resolver = resolve; });
    }
  }
}

export function createClauseQueue(): ClauseQueue {
  return new ClauseQueue();
}

/** Synthesize each queued clause with its own `generate` call, yielding PCM as each finishes. */
export async function* synthesizeClauseStream(
  queue: ClauseQueue,
  voice: string = DEFAULT_VOICE,
  speed = 1,
  signal?: AbortSignal,
): AsyncGenerator<TtsChunk, void, void> {
  const tts = await loadKokoro();
  for await (const clauseText of queue) {
    if (signal?.aborted) {
      logger.debug('Clause TTS stream aborted by caller');
      return;
    }
    const audio = await tts.generate(clauseText, { voice: voice as keyof typeof tts.voices, speed });
    yield {
      text: clauseText,
      pcm: audio.audio,
      sampleRate: audio.sampling_rate,
    };
  }
}
