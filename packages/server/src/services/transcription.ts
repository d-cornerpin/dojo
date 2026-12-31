// Audio-to-text dispatch. Local engines (local:whisper, local:moonshine) reuse voice/stt-service.ts and
// are charged $0; cloud posts a multipart body to /v1/audio/transcriptions (OpenAI-compatible), whose
// JSON `duration` gives per-minute cost. Audio bytes are resolved upstream by the tool dispatcher.

import { settingsPath } from '@dojo/shared';
import path from 'node:path';
import { spoolRecording, decodeToWav16kMono, extractAudioFromVideo } from '../agent/effects/transcode.js';
import { createLogger } from '../logger.js';
import { getDb } from '../db/connection.js';
import { getProviderCredential } from '../config/loader.js';
import { isStopFenced } from '../agent/shared-state.js';
import { openAgentCall, STOPPED_BY_USER, type AgentCallSlot } from '../agent/abortable-call.js';
import { getEffectiveTranscriptionModel, type LocalTranscriptionEngine, type TranscriptionModelChoice } from './transcription-model.js';
import { ensureSttReady, transcribeBuffer as localTranscribe, isWhisperBinaryAvailable } from '../voice/stt-service.js';
import { DEFAULT_WHISPER } from '../voice/model-manager.js';
import { failureReason, phasedTransferDeadline } from './transfer-deadline.js';
import { uploadFromDisk } from './upload-from-disk.js';
import { openAiCompatibleUrl } from './openai-compatible-url.js';

// Local clips longer than this (seconds of 16 kHz mono PCM) fall back from Moonshine, which loops on
// long-form audio, to Whisper, which chunks internally.
const MOONSHINE_MAX_SECONDS = 30;
// What this Mac may spend on a conversion, and on the words beyond the recording's own length.
const LOCAL_LIMIT_MS = 10 * 60_000;

const logger = createLogger('transcription');

// 1 GB per fetched URL (matches the chat-upload cap).
const FETCH_MAX_BYTES = 1024 * 1024 * 1024;
// Body allowance for the transfer; FETCH_TIMEOUT_MS is the time to first response only.
const FETCH_BODY_BASE_TIMEOUT_MS = 60_000;
const FETCH_BODY_CEILING_MS = 30 * 60_000;
const FETCH_TIMEOUT_MS = 30_000;

/** A recording on disk: ffmpeg takes its path, an upload its Blob. */
export interface RecordingFile { path: string; blob: Blob }

export interface TranscribeAudioRequest {
  audio: RecordingFile;
  mimeType: string;
  filename: string;
  language?: string;
  // Whose stop cuts this call; `transcribe_audio` runs synchronously inside the tool executor.
  agentId: string;
}

export interface TranscribeAudioSuccess {
  ok: true;
  text: string;
  // Best-effort input length in seconds for per-minute pricing; null when the provider did not return it.
  durationSeconds: number | null;
  latencyMs: number;
  // 'local' for Whisper / Moonshine; otherwise the provider id.
  providerId: string;
  apiModelId: string;
  costMode: 'local' | 'cloud';
}

export interface TranscribeAudioError {
  ok: false;
  error: string;
  // STOPPED is the user's own stop button, not a provider failure.
  code: 'NO_MODEL_CONFIGURED' | 'CLOUD_NO_CREDENTIAL' | 'HTTP_ERROR' | 'LOCAL_ENGINE_ERROR' | 'STOPPED' | 'UNKNOWN';
}

export type TranscribeAudioResult = TranscribeAudioSuccess | TranscribeAudioError;

// Re-exported from attachment-resolve.ts so the executor's gate loop and this handler share one resolution point.
export { resolveAttachmentPath } from './attachment-resolve.js';

// Fetch an https URL into a private file with a hard byte cap and timeout; non-https URLs are rejected.
export async function fetchAudioUrl(agentId: string, url: string): Promise<{ path: string; blob: Blob; dispose: () => Promise<void>; mimeType: string; filename: string } | { error: string; stopped?: true }> {
  // The 'turn' scope: the executor holds the turn open on this synchronous call, so the turn ending cuts it.
  const slot = openAgentCall(agentId, 'turn');
  try {
    if (slot.refused) return { error: STOPPED_BY_USER, stopped: true };
    return await dialAudioUrl(slot, url);
  } finally {
    slot.release();
  }
}

async function dialAudioUrl(slot: AgentCallSlot, url: string): Promise<{ path: string; blob: Blob; dispose: () => Promise<void>; mimeType: string; filename: string } | { error: string; stopped?: true }> {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') {
      return { error: `Only https URLs are allowed (got ${parsed.protocol}).` };
    }
    // The server must answer inside the headers window; the body then earns a deadline from its declared
    // size. The over-cap refusal below fires first, so a file past the cap is refused, not downloaded.
    const deadline = phasedTransferDeadline({
      headersMs: FETCH_TIMEOUT_MS,
      bodyBaseMs: FETCH_BODY_BASE_TIMEOUT_MS,
      bodyCeilingMs: FETCH_BODY_CEILING_MS,
      external: slot.signal,
    });
    let response: Response;
    try {
      response = await fetch(url, { signal: deadline.signal });
    } catch (err) {
      deadline.done();
      if (slot.cutByStop()) return { error: STOPPED_BY_USER, stopped: true };
      if (deadline.firedPhase() === 'headers') {
        return { error: `The server did not answer within ${Math.round(FETCH_TIMEOUT_MS / 1000)}s.` };
      }
      throw err;
    }
    if (!response.ok) {
      deadline.done();
      return { error: `Fetch returned HTTP ${response.status}.` };
    }
    const contentLength = Number(response.headers.get('content-length') ?? '0');
    const capMb = FETCH_MAX_BYTES / (1024 * 1024);
    if (contentLength > FETCH_MAX_BYTES) {
      deadline.done();
      return { error: `Audio file is too large (${(contentLength / 1024 / 1024).toFixed(1)} MB). Limit is ${capMb} MB.` };
    }
    // Headers are in and the size is inside the cap: the body gets time proportional to it.
    deadline.armBody(contentLength || null);
    let recording: Awaited<ReturnType<typeof spoolRecording>>;
    try {
      if (!response.body) throw Error('No recording in response');
      recording = await spoolRecording(response.body, FETCH_MAX_BYTES);
    } catch (err) {
      const stalled = deadline.firedPhase() === 'body';
      const granted = deadline.grantedBodyMs();
      deadline.done();
      if (slot.cutByStop()) return { error: STOPPED_BY_USER, stopped: true };
      if (stalled) {
        return { error: `The audio stopped arriving inside its ${Math.round((granted ?? 0) / 1000)}s transfer window: the download stalled rather than the file being rejected.` };
      }
      throw err;
    }
    deadline.done();
    const mimeType = response.headers.get('content-type')?.split(';')[0]?.trim() || 'audio/mpeg';
    const urlFilename = parsed.pathname.split('/').pop() ?? '';
    const filename = urlFilename || `download-${Date.now()}.mp3`;
    return { ...recording, mimeType, filename };
  } catch (err) {
    if (slot.cutByStop()) return { error: STOPPED_BY_USER, stopped: true };
    return { error: `Failed to fetch URL: ${failureReason(err)}` };
  }
}

// Maps the local engine name to the stt-service modelKey. The Whisper key must be a raw WhisperSize
// (DEFAULT_WHISPER); an unknown string silently routes back to Moonshine.
function localEngineToSttModelKey(engine: LocalTranscriptionEngine): string {
  return engine === 'whisper' ? DEFAULT_WHISPER : 'moonshine-base';
}

// True for a WAV already in the engines' format (16 kHz, mono, 16-bit PCM), skipping an ffmpeg pass.
// Any other WAV must be converted; the fmt chunk is found by walking the RIFF chunks.
function isPcmWav(bytes: Buffer): boolean {
  if (bytes.length < 12
    || bytes.subarray(0, 4).toString('ascii') !== 'RIFF'
    || bytes.subarray(8, 12).toString('ascii') !== 'WAVE') return false;
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const id = bytes.subarray(pos, pos + 4).toString('ascii');
    const size = bytes.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      if (body + 16 > bytes.length) return false;
      return bytes.readUInt16LE(body) === 1
        && bytes.readUInt16LE(body + 2) === 1
        && bytes.readUInt32LE(body + 4) === 16000
        && bytes.readUInt16LE(body + 14) === 16;
    }
    pos = body + size + (size % 2);
  }
  return false;
}

const isReady = async (audio: RecordingFile) => isPcmWav(Buffer.from(await audio.blob.slice(0, 65536).arrayBuffer()));

async function clipSeconds(audio: RecordingFile): Promise<number> {
  if (await isReady(audio)) return wavSeconds(audio.blob.size);
  const wav = await decodeToWav16kMono(audio.path);
  try { return wavSeconds(wav.blob.size); }
  finally { await wav.dispose(); }
}

// Clip length of such a WAV: 16 kHz mono 16-bit is 32_000 bytes per second, after a 44-byte header.
const wavSeconds = (bytes: number): number => Math.max(0, (bytes - 44) / 32_000);

// What a phone records and the cloud services do not take.
const CLOUD_UNREADABLE_EXTENSIONS = new Set(['.caf', '.amr', '.aac']);

// Video containers have their video track stripped first: cloud providers reject most video MIME types.
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm', '.3gp', '.m4v', '.wmv', '.flv']);
function isVideoInput(mimeType: string, filename: string): boolean {
  if (mimeType.toLowerCase().startsWith('video/')) return true;
  const ext = path.extname(filename || '').toLowerCase();
  return VIDEO_EXTENSIONS.has(ext);
}

/** What `work` gives, or the signal's reason as soon as it is cut: an engine deep in one piece must not hold the agent. */
const untilCut = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => Promise.race([work,
  new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))]);

async function transcribeLocal(
  engine: LocalTranscriptionEngine,
  req: TranscribeAudioRequest,
): Promise<TranscribeAudioResult> {
  const start = Date.now();
  const { audio } = req;
  const estimatedSeconds = wavSeconds(audio.blob.size);
  const limitMs = LOCAL_LIMIT_MS + Math.round(estimatedSeconds * 1000);
  const slot = openAgentCall(req.agentId, 'turn');
  let limit: AbortSignal | undefined;
  try {
    if (slot.refused) return { ok: false, error: STOPPED_BY_USER, code: 'STOPPED' };

    // Long clips swap Moonshine for Whisper; without Whisper installed Moonshine runs anyway.
    let effectiveEngine = engine;
    if (engine === 'moonshine' && estimatedSeconds > MOONSHINE_MAX_SECONDS && isWhisperBinaryAvailable()) {
      logger.info('Local STT: auto-falling back to Whisper for long audio', {
        estimatedSeconds: Math.round(estimatedSeconds),
        threshold: MOONSHINE_MAX_SECONDS,
        originalEngine: engine,
      });
      effectiveEngine = 'whisper';
    }

    const modelKey = localEngineToSttModelKey(effectiveEngine);
    await untilCut(ensureSttReady(modelKey), slot.signal);
    // The clock starts with the engine ready: fetching its model says nothing about the recording.
    limit = AbortSignal.timeout(limitMs);
    const signal = AbortSignal.any([slot.signal, limit]);
    const result = await untilCut(localTranscribe(audio.blob, { modelKey, language: req.language, mime: 'audio/wav', signal }), signal);
    return {
      ok: true,
      text: result.text.trim(),
      durationSeconds: estimatedSeconds || null,
      latencyMs: Date.now() - start,
      providerId: '__local__',
      apiModelId: `local:${effectiveEngine}`,
      costMode: 'local',
    };
  } catch (err) {
    if (slot.cutByStop()) return { ok: false, error: STOPPED_BY_USER, code: 'STOPPED' };
    const message = limit?.aborted
      ? `gave up after ${Math.round(limitMs / 60_000)} minutes. Try a shorter recording, or check that the file plays.`
      : err instanceof Error ? err.message : String(err);
    logger.warn('Local transcription failed', { engine, error: message });
    return { ok: false, error: `Local ${engine} transcription failed: ${message}`, code: 'LOCAL_ENGINE_ERROR' };
  } finally {
    slot.release();
  }
}

interface OpenAiCompatibleTranscriptionResponse {
  text?: string;
  duration?: number;
}

async function transcribeCloud(
  providerId: string,
  apiModelId: string,
  req: TranscribeAudioRequest,
): Promise<TranscribeAudioResult> {
  // The stop door covers the whole cloud leg (request and body read); 'turn' as for the source download.
  const slot = openAgentCall(req.agentId, 'turn');
  try {
    if (slot.refused) return { ok: false, error: STOPPED_BY_USER, code: 'STOPPED' };
    return await dialTranscribeCloud(slot, providerId, apiModelId, req);
  } finally {
    slot.release();
  }
}

async function dialTranscribeCloud(
  slot: AgentCallSlot,
  providerId: string,
  apiModelId: string,
  req: TranscribeAudioRequest,
): Promise<TranscribeAudioResult> {
  const credential = getProviderCredential(providerId);
  if (!credential) {
    return { ok: false, error: `No credential found for provider ${providerId}.`, code: 'CLOUD_NO_CREDENTIAL' };
  }

  // The provider's base URL comes from the DB so the request reaches the right host.
  const db = getDb();
  const providerRow = db.prepare('SELECT base_url FROM providers WHERE id = ?').get(providerId) as
    | { base_url: string | null }
    | undefined;
  const endpoint = openAiCompatibleUrl(providerRow?.base_url, 'audio/transcriptions');

  const start = Date.now();
  try {
    // File-backed blobs stream into the multipart request.
    const form = new FormData();
    form.append('file', req.audio.blob.slice(0, req.audio.blob.size, req.mimeType || 'audio/mpeg'), req.filename);
    form.append('model', apiModelId);
    if (req.language) form.append('language', req.language);
    // verbose_json makes the provider return `duration`.
    form.append('response_format', 'verbose_json');

    // Composed with the stop signal; 120s ceiling on the upload.
    const send = (): Promise<Response> => uploadFromDisk(endpoint, { Authorization: `Bearer ${credential}` }, form,
      AbortSignal.any([slot.signal, AbortSignal.timeout(120_000)]));
    let response = await send();
    // Some models refuse verbose_json with a 400: ask once more for plain json, which carries no length.
    if (response.status === 400) {
      form.delete('response_format');
      response = await send();
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      return {
        ok: false,
        error: `Provider returned HTTP ${response.status}: ${errText.slice(0, 300)}`,
        code: 'HTTP_ERROR',
      };
    }

    // Providers that ignore verbose_json answer text/plain.
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    let text: string;
    let duration: number | null = null;
    if (contentType.includes('application/json')) {
      const json = (await response.json()) as OpenAiCompatibleTranscriptionResponse;
      text = (json.text ?? '').trim();
      duration = typeof json.duration === 'number' && json.duration > 0 ? json.duration : null;
    } else {
      text = (await response.text()).trim();
    }
    // An answer with no length is measured from the audio, or a per-minute price would be recorded as $0.
    duration ??= await clipSeconds(req.audio).catch(() => null);

    return {
      ok: true,
      text,
      durationSeconds: duration,
      latencyMs: Date.now() - start,
      providerId,
      apiModelId,
      costMode: 'cloud',
    };
  } catch (err) {
    if (slot.cutByStop()) return { ok: false, error: STOPPED_BY_USER, code: 'STOPPED' };
    return { ok: false, error: `Cloud transcription failed: ${failureReason(err)}`, code: 'HTTP_ERROR' };
  }
}

/** `choice` is what the caller checked the spending limit of and will bill. */
export async function transcribeAudio(req: TranscribeAudioRequest, choice: TranscriptionModelChoice | null = getEffectiveTranscriptionModel()): Promise<TranscribeAudioResult> {
  if (!choice) {
    return {
      ok: false,
      code: 'NO_MODEL_CONFIGURED',
      error:
        'No transcription model is configured. Go to ' + settingsPath('transcriptionModel') + ' and pick either a local engine (Whisper / Moonshine) or a cloud model. Tell the person you are talking to transcription is unavailable until this is configured: do not retry.',
    };
  }

  // Video, and a recording the cloud does not take, become 16 kHz mono WAV once here.
  let workingReq = req;
  const ext = path.extname(req.filename || '').toLowerCase();
  const video = isVideoInput(req.mimeType, req.filename);
  let dispose: (() => Promise<void>) | undefined;
  try {
    if (video || (choice.kind === 'local' && !await isReady(req.audio)) || (choice.kind === 'cloud' && CLOUD_UNREADABLE_EXTENSIONS.has(ext))) {
      const audioWav = await (video ? extractAudioFromVideo : decodeToWav16kMono)(req.audio.path, AbortSignal.timeout(LOCAL_LIMIT_MS));
      dispose = audioWav.dispose;
      // The .wav extension keeps the upload sane for cloud providers; the stem keeps the source recognizable.
      const stem = path.basename(req.filename, path.extname(req.filename)) || 'audio';
      workingReq = {
        ...req,
        audio: audioWav,
        mimeType: 'audio/wav',
        filename: `${stem}.wav`,
      };
      logger.info('Converted to WAV for transcription', {
        sourceFilename: req.filename,
        sourceMime: req.mimeType,
        sourceBytes: req.audio.blob.size,
        audioBytes: audioWav.blob.size,
      });
    }
    return await (choice.kind === 'local' ? transcribeLocal(choice.localEngine, workingReq)
      : transcribeCloud(choice.providerId, choice.apiModelId, workingReq));
  } catch (err) {
    if (isStopFenced(req.agentId)) return { ok: false, error: STOPPED_BY_USER, code: 'STOPPED' };
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: 'LOCAL_ENGINE_ERROR',
      error: `Failed to ${video ? 'extract audio from video' : `convert the ${ext} recording`}: ${message}. Make sure the file is a supported ${video ? 'video container' : 'recording'} and ffmpeg is installed.`,
    };
  } finally { await dispose?.(); }
}
