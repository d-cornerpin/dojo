import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../logger.js';
import { homeDir } from '../home.js';
import { VOICES } from './voices.js';

const logger = createLogger('voice-models');

export const VOICE_ROOT = path.join(homeDir(), '.dojo', 'voice');
export const MODELS_DIR = path.join(VOICE_ROOT, 'models');

/** A file of a model, where it comes from and about how big it is (a content-length header overrides the size). */
interface ModelFile { path: string; url: string; approxBytes: number }

// Phonon, the local voice: the model and every English voice, each repository pinned to one commit. The program
// that speaks it sits beside packages/ in a development tree and in the shipped platform alike.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
export const PHONON_PROGRAM = path.join(repoRoot, 'voice-helper', 'build', 'dojo-voice');
/** The program is ended when it owes a line this long; on a Mac at seven times its load it was silent for 2 s. */
export const PHONON_QUIET_MS = 10_000;
export const PHONON_DIR = path.join(VOICE_ROOT, 'phonon');
export const PHONON_MODEL_ID = 'gradium/phonon-31m-en';
const PHONON_MODEL_URL = `https://huggingface.co/${PHONON_MODEL_ID}/resolve/92741c5b07d085ff840e26fea8ce43110b87852f`;
const PHONON_VOICES_URL = 'https://huggingface.co/gradium/phonon-voices/resolve/6eb682034a8b7ddf8b0cc14664975b93f1bcb403';
const PHONON_FILES: ModelFile[] = [
  { path: 'config.json', url: `${PHONON_MODEL_URL}/config.json`, approxBytes: 4_634 },
  { path: 'tokenizer.json', url: `${PHONON_MODEL_URL}/tokenizer.json`, approxBytes: 277_967 },
  { path: 'model.q8.gguf', url: `${PHONON_MODEL_URL}/model.q8.gguf`, approxBytes: 64_512_352 },
  ...VOICES.map(({ id }) => ({ path: `voices/${id}.safetensors`, url: `${PHONON_VOICES_URL}/voices/${id}.safetensors`, approxBytes: 256_136 })),
];
export const PHONON_BYTES = PHONON_FILES.reduce((sum, f) => sum + f.approxBytes, 0);

export type WhisperSize = 'base.en' | 'small.en' | 'medium.en' | 'large-v3-turbo';

interface WhisperSpec {
  size: WhisperSize;
  filename: string;
  url: string;
  approxBytes: number;
  label: string;
}

export const WHISPER_MODELS: Record<WhisperSize, WhisperSpec> = {
  'base.en': {
    size: 'base.en',
    filename: 'ggml-base.en.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin',
    approxBytes: 147_964_211,
    label: 'Base (English only, fast, lower quality)',
  },
  'small.en': {
    size: 'small.en',
    filename: 'ggml-small.en.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin',
    approxBytes: 487_601_967,
    label: 'Small (English only)',
  },
  'medium.en': {
    size: 'medium.en',
    filename: 'ggml-medium.en.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.en.bin',
    approxBytes: 1_533_763_059,
    label: 'Medium (English only)',
  },
  'large-v3-turbo': {
    size: 'large-v3-turbo',
    filename: 'ggml-large-v3-turbo-q5_0.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
    approxBytes: 574_041_193,
    label: 'Large v3 Turbo (multilingual, best quality, default)',
  },
};

export const DEFAULT_WHISPER: WhisperSize = 'large-v3-turbo';

// Moonshine (STT) runs on transformers.js, whose own cache layer fails on these files: every file is downloaded
// straight from the HF resolve URLs into MOONSHINE_CACHE_DIR.

export const MOONSHINE_CACHE_DIR = path.join(VOICE_ROOT, 'moonshine');
export const MOONSHINE_MODEL_ID = 'onnx-community/moonshine-base-ONNX';

/**
 * Files the ASR pipeline needs for Moonshine at dtype='q8' (transformers appends `_quantized` to the
 * encoder/decoder names; the merged decoder serves both initial and incremental decoding).
 */
const MOONSHINE_REQUIRED_FILES: ModelFile[] = [
  { path: 'config.json',                              approxBytes: 922 },
  { path: 'generation_config.json',                   approxBytes: 147 },
  { path: 'preprocessor_config.json',                 approxBytes: 128 },
  { path: 'special_tokens_map.json',                  approxBytes: 3 },
  { path: 'tokenizer.json',                           approxBytes: 3_761_754 },
  { path: 'tokenizer_config.json',                    approxBytes: 135_735 },
  { path: 'onnx/encoder_model_quantized.onnx',         approxBytes: 20_513_063 },
  { path: 'onnx/decoder_model_merged_quantized.onnx',  approxBytes: 42_498_870 },
].map((f) => ({ ...f, url: `https://huggingface.co/${MOONSHINE_MODEL_ID}/resolve/main/${f.path}` }));

export function moonshineLocalDir(): string {
  return path.join(MOONSHINE_CACHE_DIR, 'onnx-community', 'moonshine-base-ONNX');
}

const allOnDisk = (dir: string, files: ModelFile[]): boolean => files.every((f) => {
  try { return fs.statSync(path.join(dir, f.path)).size > 0; } catch { return false; }
});

export const isMoonshineFullyDownloaded = (): boolean => allOnDisk(moonshineLocalDir(), MOONSHINE_REQUIRED_FILES);
export const isPhononDownloaded = (): boolean => allOnDisk(PHONON_DIR, PHONON_FILES);

export function moonshineCacheBytes(): number {
  return dirSizeSync(moonshineLocalDir());
}

/** What a Mac that spoke with Kokoro still holds. The bare folder came with every start, so it is no sign. */
const KOKORO_DIR = path.join(VOICE_ROOT, 'kokoro');
export const isKokoroOnDisk = (): boolean => fs.existsSync(path.join(KOKORO_DIR, 'onnx-community'));
export const deleteKokoro = (): Promise<void> => fsp.rm(KOKORO_DIR, { recursive: true, force: true });
/** The name its owner gave an imported Kokoro voice; undefined for any other. */
export const importedVoiceName = (id: string): string | undefined => {
  try { return (JSON.parse(fs.readFileSync(path.join(VOICE_ROOT, 'custom', `${id}.json`), 'utf8')) as { name?: string }).name; } catch { return undefined; }
};

export interface DownloadProgress {
  kind: 'whisper' | 'phonon' | 'moonshine';
  modelId: string;
  bytesDownloaded: number;
  bytesTotal: number;
}

export type ProgressCallback = (p: DownloadProgress) => void;

async function ensureDir(dir: string): Promise<void> {
  await fsp.mkdir(dir, { recursive: true });
}

/**
 * Attach the 'error' listener every download writer needs: an unhandled write failure is an uncaught
 * exception and index.ts exits the process on those. The first error is remembered so the download loops
 * throw the real cause; `close()` ends the stream without end()'s ERR_STREAM_DESTROYED replacing it.
 */
function watchDownloadWriter(writer: fs.WriteStream) {
  let firstError: Error | undefined;
  writer.on('error', (err) => { if (!firstError) firstError = err; });
  return {
    firstError: () => firstError,
    close: () => new Promise<void>((resolve, reject) => {
      writer.end((err?: Error | null) => (!err || firstError ? resolve() : reject(err)));
    }),
  };
}

export function whisperPath(size: WhisperSize): string {
  return path.join(MODELS_DIR, WHISPER_MODELS[size].filename);
}

export function isWhisperInstalled(size: WhisperSize): boolean {
  try {
    const stat = fs.statSync(whisperPath(size));
    return stat.size > 0;
  } catch {
    return false;
  }
}

export async function ensureWhisperModel(
  size: WhisperSize,
  onProgress?: ProgressCallback,
): Promise<string> {
  await ensureDir(MODELS_DIR);
  const dest = whisperPath(size);
  if (isWhisperInstalled(size)) {
    return dest;
  }

  const spec = WHISPER_MODELS[size];
  logger.info('Downloading whisper model', { size, url: spec.url, dest });

  const tmp = dest + '.partial';
  // Clean any prior partial download so we don't resume into corrupt bytes.
  try { await fsp.unlink(tmp); } catch { /* ignore */ }

  const res = await fetch(spec.url);
  if (!res.ok || !res.body) {
    throw new Error(`whisper download failed: ${res.status} ${res.statusText}`);
  }

  const totalHeader = res.headers.get('content-length');
  const bytesTotal = totalHeader ? Number(totalHeader) : spec.approxBytes;

  const reader = res.body.getReader();
  const writer = fs.createWriteStream(tmp);
  const watch = watchDownloadWriter(writer);

  let bytesDownloaded = 0;
  let lastReport = 0;
  const REPORT_EVERY = 512 * 1024; // throttle progress to once per 512KB

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      // One write in flight at a time keeps memory flat when the disk is slower than the network.
      await new Promise<void>((resolve) => {
        writer.write(Buffer.from(value), () => resolve());
      });
      const writeErr = watch.firstError();
      if (writeErr) throw writeErr;
      bytesDownloaded += value.byteLength;
      if (onProgress && bytesDownloaded - lastReport >= REPORT_EVERY) {
        lastReport = bytesDownloaded;
        onProgress({ kind: 'whisper', modelId: size, bytesDownloaded, bytesTotal });
      }
    }
  } finally {
    await watch.close();
  }

  const streamErr = watch.firstError();
  if (streamErr) throw streamErr;

  await fsp.rename(tmp, dest);
  if (onProgress) {
    onProgress({ kind: 'whisper', modelId: size, bytesDownloaded, bytesTotal: bytesDownloaded });
  }
  logger.info('Whisper model downloaded', { size, bytes: bytesDownloaded });
  return dest;
}

export interface InstalledModelInfo {
  kind: 'whisper' | 'phonon' | 'moonshine';
  id: string;
  filename: string;
  bytes: number;
  installed: boolean;
}

export function listInstalledModels(): InstalledModelInfo[] {
  const out: InstalledModelInfo[] = [];

  for (const size of Object.keys(WHISPER_MODELS) as WhisperSize[]) {
    const p = whisperPath(size);
    let bytes = 0;
    let installed = false;
    try {
      const stat = fs.statSync(p);
      bytes = stat.size;
      installed = bytes > 0;
    } catch { /* not installed */ }
    out.push({
      kind: 'whisper',
      id: size,
      filename: WHISPER_MODELS[size].filename,
      bytes,
      installed,
    });
  }

  out.push({
    kind: 'phonon',
    id: PHONON_MODEL_ID,
    filename: PHONON_MODEL_ID,
    bytes: dirSizeSync(PHONON_DIR),
    installed: isPhononDownloaded(),
  });

  // Moonshine: the canonical "installed" check is every required file present; cache size is a soft signal.
  out.push({
    kind: 'moonshine',
    id: MOONSHINE_MODEL_ID,
    filename: MOONSHINE_MODEL_ID,
    bytes: moonshineCacheBytes(),
    installed: isMoonshineFullyDownloaded(),
  });

  return out;
}

/**
 * Direct download of a model's files into its own folder. Idempotent: skips files already present with
 * non-zero size, and streams through .partial then renames so a crash never leaves a half file.
 */
async function ensureModelFiles(
  kind: 'phonon' | 'moonshine',
  modelId: string,
  baseDir: string,
  requiredFiles: ModelFile[],
  onProgress?: ProgressCallback,
): Promise<void> {
  await ensureDir(baseDir);

  const filesToFetch: Array<ModelFile & { dest: string }> = [];
  let totalBytes = 0;
  let alreadyHave = 0;
  for (const f of requiredFiles) {
    const dest = path.join(baseDir, f.path);
    let onDisk = 0;
    try { onDisk = fs.statSync(dest).size; } catch { /* missing */ }
    totalBytes += Math.max(onDisk, f.approxBytes);
    if (onDisk > 0) {
      alreadyHave += onDisk;
    } else {
      filesToFetch.push({ ...f, dest });
    }
  }

  if (filesToFetch.length === 0) {
    onProgress?.({ kind, modelId, bytesDownloaded: totalBytes, bytesTotal: totalBytes });
    return;
  }

  let runningBytes = alreadyHave;
  onProgress?.({ kind, modelId, bytesDownloaded: runningBytes, bytesTotal: totalBytes });

  for (const file of filesToFetch) {
    const tmp = file.dest + '.partial';
    try { await fsp.unlink(tmp); } catch { /* ignore */ }
    await ensureDir(path.dirname(file.dest));

    logger.info(`Downloading ${kind} file`, { file: file.path, url: file.url });
    const res = await fetch(file.url);
    if (!res.ok || !res.body) {
      throw new Error(`${kind} file download failed (${file.path}): HTTP ${res.status} ${res.statusText}`);
    }

    const cl = res.headers.get('content-length');
    if (cl) {
      const actualBytes = Number(cl);
      if (Number.isFinite(actualBytes) && actualBytes > 0) {
        totalBytes = totalBytes - file.approxBytes + actualBytes;
      }
    }

    const reader = res.body.getReader();
    const writer = fs.createWriteStream(tmp);
    const watch = watchDownloadWriter(writer);
    let lastReport = runningBytes;
    const REPORT_EVERY = 256 * 1024;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        await new Promise<void>((resolve) => {
          writer.write(Buffer.from(value), () => resolve());
        });
        const writeErr = watch.firstError();
        if (writeErr) throw writeErr;
        runningBytes += value.byteLength;
        if (onProgress && runningBytes - lastReport >= REPORT_EVERY) {
          lastReport = runningBytes;
          onProgress({ kind, modelId, bytesDownloaded: Math.min(runningBytes, totalBytes), bytesTotal: totalBytes });
        }
      }
    } finally {
      await watch.close();
    }

    const streamErr = watch.firstError();
    if (streamErr) throw streamErr;

    await fsp.rename(tmp, file.dest);
    logger.info(`${kind} file written`, { file: file.path });
  }

  onProgress?.({ kind, modelId, bytesDownloaded: totalBytes, bytesTotal: totalBytes });
}

/** Download the Phonon model and all its voices into PHONON_DIR. Idempotent. */
export async function ensurePhononFiles(onProgress?: ProgressCallback): Promise<void> {
  return ensureModelFiles('phonon', PHONON_MODEL_ID, PHONON_DIR, PHONON_FILES, onProgress);
}

/** Download every required Moonshine file directly into MOONSHINE_CACHE_DIR. Idempotent. */
export async function ensureMoonshineFiles(onProgress?: ProgressCallback): Promise<void> {
  return ensureModelFiles(
    'moonshine',
    MOONSHINE_MODEL_ID,
    moonshineLocalDir(),
    MOONSHINE_REQUIRED_FILES,
    onProgress,
  );
}

function dirSizeSync(dir: string): number {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        total += dirSizeSync(full);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch { /* ignore */ }
      }
    }
  } catch { /* dir missing */ }
  return total;
}

export function totalVoiceDiskBytes(): number {
  let total = 0;
  for (const info of listInstalledModels()) {
    total += info.bytes;
  }
  return total;
}

export async function deleteModel(kind: 'whisper' | 'phonon' | 'moonshine', id: string): Promise<void> {
  if (kind === 'whisper') {
    if (!(id in WHISPER_MODELS)) {
      throw new Error(`Unknown whisper size: ${id}`);
    }
    const p = whisperPath(id as WhisperSize);
    try { await fsp.unlink(p); } catch { /* already gone */ }
    logger.info('Deleted whisper model', { size: id });
    return;
  }
  if (kind === 'phonon') {
    await fsp.rm(PHONON_DIR, { recursive: true, force: true });
    logger.info('Deleted the Phonon files');
    return;
  }
  if (kind === 'moonshine') {
    try { await fsp.rm(moonshineLocalDir(), { recursive: true, force: true }); } catch { /* ignore */ }
    logger.info('Deleted moonshine cache');
    return;
  }
  throw new Error(`Unknown model kind: ${kind}`);
}

export async function freeDiskMb(): Promise<number> {
  try {
    const stat = await fsp.statfs(homeDir());
    return Math.floor((stat.bavail * stat.bsize) / (1024 * 1024));
  } catch {
    return -1;
  }
}
