import { held } from '../agent/idle-close.js';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { promisify } from 'node:util';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { ownerConditionCleared, tellOwner } from '../healer/owner-notices.js';
import { PHONON_DIR, PHONON_PROGRAM, PHONON_QUIET_MS, ensurePhononFiles, isPhononDownloaded } from './model-manager.js';
import { DEFAULT_VOICE, isVoice } from './voices.js';
import { pcm16ToFloat, wavToFloat32 } from './wav.js';

const logger = createLogger('voice-tts');

export interface Speech { pcm: Float32Array; sampleRate: number }
interface Phonon {
  say: (text: string, voice: string, pace: number) => Promise<Speech>;
  stop: () => void;
}

const wordsOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

let downloading: Promise<void> | null = null;
const DOWNLOADING = 'The new voice is still downloading';
let notOnDisk = DOWNLOADING;

/** Download what Phonon still needs, one download at a time whoever asks, its progress shown on the dashboard. */
export function downloadPhonon(): Promise<void> {
  downloading ??= ensurePhononFiles((data) => broadcast({ type: 'voice:model_download', data }))
    .then(() => { notOnDisk = DOWNLOADING; }, (err) => { notOnDisk = `The new voice could not be downloaded (${wordsOf(err)})`; throw err; })
    .finally(() => { downloading = null; });
  return downloading;
}

/**
 * Start the program that speaks: one JSON line in for each sentence, JSON lines out with its sound in pieces. A
 * sentence it refuses rejects that call only; the program ending rejects every waiting call and runs `onGone`. While
 * it loads or owes sound, it is ended when no line has come for PHONON_QUIET_MS.
 */
function startPhonon(onGone: () => void): Promise<Phonon> {
  return new Promise((resolve, reject) => {
    const child = spawn(PHONON_PROGRAM, [PHONON_DIR], { stdio: 'pipe' });
    const waiting = new Map<number, { pieces: Buffer[]; resolve: (s: Speech) => void; reject: (e: Error) => void }>();
    let nextId = 0;
    let sampleRate = 0;
    let lastWords = '';
    let quiet: NodeJS.Timeout | undefined;
    const waitForLine = (): void => {
      clearTimeout(quiet);
      if (sampleRate > 0 && waiting.size === 0) return;
      quiet = setTimeout(() => { lastWords = 'it stopped answering'; child.kill('SIGKILL'); }, PHONON_QUIET_MS);
    };
    waitForLine();
    const ended = (reason: string): void => {
      clearTimeout(quiet);
      const err = new Error(`The local voice cannot run on this Mac (${lastWords || reason})`);
      for (const w of waiting.values()) w.reject(err);
      waiting.clear();
      reject(err);   // without effect once it was ready
      onGone();
    };
    child.once('error', (err) => ended(err.message));
    child.once('close', (code, signal) => ended(`it ended with ${signal ?? `code ${code}`}`));
    child.stdin.on('error', () => { /* it ended: 'close' says so */ });
    child.stderr.on('data', (words: Buffer) => { lastWords = words.toString().trim().slice(-200) || lastWords; });
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let msg: { ready?: number; id?: number; pcm?: string; done?: boolean; error?: string };
      try { msg = JSON.parse(line) as typeof msg; } catch { return; }   // a line its end cut off
      if (msg.ready) {
        sampleRate = msg.ready;
        waitForLine();
        resolve({
          say: (text, voice, pace) => new Promise((res, rej) => {
            const id = nextId++;
            waiting.set(id, { pieces: [], resolve: res, reject: rej });
            if (waiting.size === 1) waitForLine();
            child.stdin.write(`${JSON.stringify({ id, text, voice, pace })}\n`);
          }),
          stop: () => child.kill('SIGKILL'),
        });
        return;
      }
      const w = waiting.get(msg.id ?? -1);
      if (!w) return;
      if (!msg.pcm) waiting.delete(msg.id!);
      waitForLine();
      if (msg.pcm) { w.pieces.push(Buffer.from(msg.pcm, 'base64')); return; }
      if (msg.error) w.reject(new Error(msg.error));
      else w.resolve({ pcm: pcm16ToFloat(Buffer.concat(w.pieces)), sampleRate });
    });
  });
}

let phonon: Promise<Phonon> | null = null;

/** Phonon, loaded: downloaded first when it is not on disk, started again after it ended. */
function speaker(): Promise<Phonon> {
  if (phonon) return phonon;
  const loading: Promise<Phonon> = (async () => {
    if (!isPhononDownloaded()) await downloadPhonon();
    return startPhonon(() => { if (phonon === loading) phonon = null; });
  })();
  phonon = loading;
  // A failed load is not kept, so the next sentence tries again.
  loading.catch((err) => {
    logger.warn('Phonon could not be loaded', { error: wordsOf(err) });
    if (phonon === loading) phonon = null;
  });
  return loading;
}

function withSpeaker<T>(run: (p: Phonon) => Promise<T>): Promise<T> {
  return held('speaker', 90_000, async () => {
    const last = phonon;
    phonon = null;
    (await last)?.stop();
  }, async () => run(await speaker()));
}

export function loadPhonon(): Promise<void> {
  return withSpeaker(async () => {});
}

export function isPhononLoaded(): boolean {
  return phonon !== null;
}

/** End the program: its files are being deleted. */
export function stopPhonon(): void {
  void phonon?.then((p) => p.stop(), () => { /* it never started */ });
}

/** The speed the user chose as Phonon's own control, which bends unevenly around normal and reaches no further. */
const paceOf = (speed: number): number => Math.max(-0.6, Math.min(0.4, (1 - speed) * (speed > 1 ? 1.25 : 2)));

/** Phonon ends every piece in a sentence's quiet; one cut at a comma keeps a comma's worth after its last sound. */
function commaPause({ pcm, sampleRate }: Speech): Speech {
  let end = pcm.length;
  while (end > 0 && Math.abs(pcm[end - 1]) < 0.01) end--;
  return { pcm: pcm.subarray(0, end + sampleRate / 5), sampleRate };
}

/** One sentence in the local voice, or the reason why not. */
export async function speakWithPhonon(text: string, voice: string, speed: number): Promise<Speech> {
  if (!isPhononDownloaded()) {
    void downloadPhonon().catch(() => { /* the next sentence says why */ });
    throw new Error(notOnDisk);
  }
  try {
    const speech = await withSpeaker(p => p.say(text, voice, paceOf(speed)));
    return /[,;:]$/.test(text) ? commaPause(speech) : speech;
  } catch (err) {
    // A refusal that names the voice's own file: the file is damaged, so it goes and is fetched again.
    const file = `${voice}.safetensors`;
    if (!isVoice(voice) || !wordsOf(err).includes(file)) throw err;
    await fs.rm(path.join(PHONON_DIR, 'voices', file), { force: true });
    notOnDisk = 'The file of the chosen voice was damaged and is being fetched again';
    void downloadPhonon().catch(() => { /* the next sentence says why */ });
    throw new Error(notOnDisk);
  }
}

/** macOS's own voice, on every Mac without a download. It writes a file and plays nothing here. */
async function speakWithMac(text: string, speed: number): Promise<Speech> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dojo-say-'));
  try {
    const file = path.join(dir, 'said.wav');
    const said = promisify(execFile)('/usr/bin/say', ['-o', file, '--file-format=WAVE', '--data-format=LEI16@24000', '-r', String(Math.round(175 * speed)), '-f', '-']);
    said.child.stdin?.on('error', () => { /* it ended: the promise says so */ });
    said.child.stdin?.end(text);
    await said;
    return { pcm: wavToFloat32(await fs.readFile(file)), sampleRate: 24_000 };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const CARD = 'localvoice';

/** One sentence as sound. When Phonon cannot speak it, the Mac's own voice does and the owner is told why. */
export async function synthesizeOnce(text: string, voice: string = DEFAULT_VOICE, speed = 1): Promise<Speech> {
  try {
    const speech = await speakWithPhonon(text, voice, speed);
    ownerConditionCleared(CARD);
    return speech;
  } catch (err) {
    logger.warn("The Mac's own voice speaks this sentence", { reason: wordsOf(err) });
    // A single sentence Phonon refused leaves it running: nothing for the owner to know.
    if (!isPhononDownloaded() || !isPhononLoaded()) tellOwner(CARD, `${wordsOf(err)}, so the Mac's own voice speaks for now.`);
    return speakWithMac(text, speed);
  }
}

export interface TtsChunk extends Speech {
  text: string;
}

/**
 * Producer/consumer queue of pre-split clauses: the caller pushes ready clauses and synthesizeClauseStream
 * synthesizes one at a time.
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

/** Synthesize the queued clauses one by one, yielding the sound of each as it finishes. */
export async function* synthesizeClauseStream(
  queue: ClauseQueue,
  voice: string = DEFAULT_VOICE,
  speed = 1,
  signal?: AbortSignal,
): AsyncGenerator<TtsChunk, void, void> {
  for await (const clauseText of queue) {
    if (signal?.aborted) {
      logger.debug('Clause TTS stream aborted by caller');
      return;
    }
    yield { text: clauseText, ...await synthesizeOnce(clauseText, voice, speed) };
  }
}
