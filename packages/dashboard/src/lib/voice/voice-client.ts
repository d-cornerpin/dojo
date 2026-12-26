/**
 * Browser-side voice client: vad-web mic capture, a voice-backend WebSocket,
 * scheduled TTS playback. Barge-in: speech while speaking cancels the reply.
 */

import { MicVAD } from '@ricky0123/vad-web';
import * as ortEnv from 'onnxruntime-web';
import { fetchUrl, getToken } from '../api';

export type VoiceState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'capturing'
  | 'transcribing'
  | 'waiting'
  | 'speaking'
  | 'error'
  /** Mic on, transcripts dropped until the wake phrase; the UI shows it apart from `listening`. */
  | 'passive';

export interface VoiceClientOptions {
  agentId: string;
  /** Override for the WS endpoint; defaults to `/api/ws/voice`. */
  wsUrl?: string;
  wakePhrase?: string;
  sleepPhrase?: string;
  /** Detected speech while the agent speaks interrupts it. Off by
   *  default: phone speakers echo TTS into the mic. */
  bargeInEnabled?: boolean;
  /** When true, play the wake / sleep / prompt-sent chimes. On by default. */
  soundEffectsEnabled?: boolean;
}

// The VAD only spots pauses; the end-of-turn decision is server-side. Short
// enough to stay responsive, long enough to ignore micro-pauses.
const VAD_REDEMPTION_MS = 250;

// Below this RMS a frame is pure silence: a working mic in a quiet room reads 0.001+.
const SILENCE_RMS = 0.0003;

export interface VoiceClientEvents {
  'state-change': (state: VoiceState) => void;
  /** Live partial transcript fired ~1×/sec while user is still speaking. Replaces itself. */
  'partial-transcript': (text: string) => void;
  'final-transcript': (text: string) => void;
  'tts-start': () => void;
  'tts-end': (info: { interrupted: boolean }) => void;
  /** Speech probability 0..1 per VAD frame (~30ms). Drives the volume meter. */
  'audio-level': (level: number) => void;
  /** Wake phrase heard; session is now active. */
  'wake': (info: { phrase: string; remainder: string | null }) => void;
  /** Sleep phrase heard; session is back to passive. */
  'sleep': (info: { phrase: string }) => void;
  'muted-change': (muted: boolean) => void;
  /** Spoken words went as the answer to this message. */
  replied: (messageId: string) => void;
  /** Non-fatal server notice (e.g. the cloud voice hiccupped and this reply
   *  plays in the local voice). Unlike `error` this never touches state; the
   *  consumer renders an info toast. */
  notice: (message: string) => void;
  error: (message: string) => void;
}

type Listener<T extends keyof VoiceClientEvents> = VoiceClientEvents[T];

// Backend-served, so the path stays same-origin in dev and prod; as the
// wasmPaths prefix ORT fetches its own .mjs/.wasm there, away from vite.
const VAD_ASSET_BASE = '/api/voice/assets/vad/';
const ORT_ASSET_BASE = '/api/voice/assets/ort/';

// Heuristic mobile detection; iPadOS reports as Macintosh, touch points
// catch it. A false positive on a desktop only costs barge-in.
function isMobileUserAgent(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPod|Android|Mobile|webOS/i.test(ua)) return true;
  // iPad reports as Macintosh; touch points give it away.
  if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return true;
  return false;
}

// `_stream` is a private vad-web property, verified on the pinned dep.
function micStream(vad: MicVAD): MediaStream | null | undefined {
  return (vad as unknown as { _stream?: MediaStream | null })._stream;
}

function configureOrt() {
  try {
    const env = (ortEnv as { env?: { wasm?: { wasmPaths?: string; numThreads?: number } } }).env;
    if (env?.wasm) {
      env.wasm.wasmPaths = ORT_ASSET_BASE;
      // One thread avoids the COOP/COEP headers we don't serve; the silero
      // model is tiny, so single-thread throughput is fine.
      env.wasm.numThreads = 1;
    }
  } catch { /* ignore */ }
}

export class VoiceClient {
  readonly agentId: string;
  wakePhrase: string;
  sleepPhrase: string;
  bargeInEnabled: boolean;
  soundEffectsEnabled: boolean;
  /** The message the spoken words answer, asked as they end. */
  replyTo: () => string | undefined = () => undefined;
  private wsUrl: string;

  state: VoiceState = 'idle';
  private ws: WebSocket | null = null;
  private vad: MicVAD | null = null;
  // Advanced by every teardown: a start that finds it moved was ended while it waited.
  private session = 0;
  private audioContext: AudioContext | null = null;

  private scheduledSources: AudioBufferSourceNode[] = [];
  private nextStartTime = 0;
  // After a barge-in, drop in-flight WAV chunks; the TTS backend checks the
  // abort signal only between sentences. Cleared on the next tts_start.
  private discardIncomingAudio = false;
  // Counts the times playback was cut off (stop, barge-in, sleep): a sound still decoding then is stale.
  private cuts = 0;
  private isCapturing = false;
  // A suppressed speech-start (echo with barge-in off); its end must no-op.
  private suppressedCurrentUtterance = false;
  // The server fires tts_end once all chunks are sent, but playback runs
  // seconds longer; flipping then opens the mic to echo, so wait for onended.
  private ttsEndPendingPlayback = false;
  // Fallback timer leaving 'speaking' when the last chunk should be done; rearmed by late chunks.
  private ttsEndTimeout: number | null = null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private listeners: { [K in keyof VoiceClientEvents]?: Set<any> } = {};

  // User mute: mic tracks off (OS indicators clear) and VAD paused; TTS playback keeps running.
  private muted = false;
  // The mute presses of this session, carried out in order.
  private presses: Promise<void> = Promise.resolve();
  private silentSince: number | null = null;
  private silenceTold = false;

  constructor(opts: VoiceClientOptions) {
    this.agentId = opts.agentId;
    this.wakePhrase = opts.wakePhrase ?? 'hey agent';
    this.sleepPhrase = opts.sleepPhrase ?? 'stop listening';
    this.bargeInEnabled = opts.bargeInEnabled ?? false;
    this.soundEffectsEnabled = opts.soundEffectsEnabled ?? true;
    this.wsUrl = opts.wsUrl ?? '/api/ws/voice';
  }

  on<T extends keyof VoiceClientEvents>(event: T, fn: Listener<T>): void {
    if (!this.listeners[event]) this.listeners[event] = new Set();
    this.listeners[event]!.add(fn);
  }

  private emit<T extends keyof VoiceClientEvents>(event: T, ...args: Parameters<Listener<T>>): void {
    const set = this.listeners[event];
    if (!set) return;
    for (const fn of set) {
      try { (fn as (...a: unknown[]) => void)(...args); } catch (err) { console.warn('[voice] listener error', err); }
    }
  }

  private setState(next: VoiceState): void {
    if (this.state === next) return;
    this.state = next;
    this.emit('state-change', next);
    this.syncMicTrack();
  }

  // Hardware-equivalent mute: the track goes silent and the press is told at once; the VAD then closes or
  // reopens the microphone (OS indicators follow), one press after another. TTS playback is unaffected.
  async setMuted(muted: boolean): Promise<void> {
    if (this.muted === muted) return;
    this.muted = muted;
    if (muted) this.cancelUtterance();   // a paused detector never ends the words it was hearing
    this.syncMicTrack();
    this.emit('muted-change', muted);
    const vad = this.vad;
    if (vad) this.presses = this.presses.then(() => this.followMute(vad));
    await this.presses;
  }

  // Unmute opens a new microphone after a short wait; by then the session may be over or the agent speaking.
  private async followMute(vad: MicVAD): Promise<void> {
    if (vad !== this.vad) return;
    try {
      await (this.muted ? vad.pause() : vad.start());
    } catch (err) { console.warn('[voice] mute or unmute failed', err); }
    if (vad === this.vad) this.syncMicTrack();
    else micStream(vad)?.getTracks().forEach((track) => track.stop());
  }

  isMuted(): boolean { return this.muted; }

  // A mic that opens but delivers only zeros (muted at the OS, wrong input) earns one notice per session.
  private watchSilence(rms: number): void {
    if (this.state !== 'listening' || this.muted || rms >= SILENCE_RMS) {
      this.silentSince = null;
      return;
    }
    this.silentSince ??= performance.now();
    if (!this.silenceTold && performance.now() - this.silentSince >= 5000) {
      this.silenceTold = true;
      this.emit('notice', "I can't hear anything. Check that the right microphone is selected and not muted.");
    }
  }

  // The track is on unless the user muted it. Half-duplex on mobile: echoCancellation is not enough on phone
  // loudspeakers, so there it is also off while the agent speaks.
  private syncMicTrack(): void {
    const enabled = !this.muted && !(this.state === 'speaking' && isMobileUserAgent());
    if (this.vad) micStream(this.vad)?.getAudioTracks().forEach((track) => { track.enabled = enabled; });
  }

  isActive(): boolean { return this.state !== 'idle' && this.state !== 'error'; }

  async start(): Promise<void> {
    if (this.isActive()) return;
    const session = this.session;
    // A fresh session always starts unmuted; a carried mute reads as a broken mic.
    if (this.muted) {
      this.muted = false;
      this.emit('muted-change', false);
    }
    this.silentSince = null;
    this.silenceTold = false;
    this.setState('connecting');

    // Fail before getUserMedia's opaque NotAllowedError: the mic needs HTTPS.
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      this.fail('insecure_context', new Error('Voice mode needs HTTPS, open this site via the tunnel URL.'));
      return;
    }

    configureOrt();

    // No sampleRate hint: Safari rejects non-native rates, and vad-web and
    // decodeAudioData resample on their own, so let the browser pick.
    try {
      // Reuse the existing context; a fresh one on iOS can stay permanently
      // silent, resuming the original avoids that.
      if (!this.audioContext || (this.audioContext as AudioContext & { state: AudioContextState }).state === 'closed') {
        this.audioContext = new AudioContext();
      }
      if (this.audioContext.state === 'suspended') await this.audioContext.resume();
      // iOS only makes output audible after a buffer plays inside the user
      // gesture; this silent frame satisfies that.
      try {
        const unlock = this.audioContext.createBuffer(1, 1, 22_050);
        const src = this.audioContext.createBufferSource();
        src.buffer = unlock;
        src.connect(this.audioContext.destination);
        src.start(0);
      } catch { /* ignore, only iOS strictly needs this */ }
      // nextStartTime can sit far in the future from a prior session while a
      // fresh context counts from ~0; without this the first chunk plays late.
      this.nextStartTime = this.audioContext.currentTime;
      // iOS suspends the context when backgrounded; resume on return.
      this.installVisibilityResume();
    } catch (err) {
      this.fail('audio_context_failed', err);
      return;
    }

    let ws: WebSocket;
    try {
      ws = await this.openWebSocket();
    } catch (err) {
      if (session === this.session) this.fail('ws_open_failed', err);
      return;
    }
    if (session !== this.session) {
      ws.close();
      return;
    }
    this.ws = ws;

    try {
      const vad = await MicVAD.new({
        model: 'v5',
        baseAssetPath: VAD_ASSET_BASE,
        onnxWASMBasePath: ORT_ASSET_BASE,
        // vad-web's default getStream already requests echoCancellation,
        // noiseSuppression and AGC; don't override it (merge them if added).
        // Short fixed redemption; the end-of-turn decision is server-side.
        redemptionMs: VAD_REDEMPTION_MS,
        onSpeechStart: () => {
          this.isCapturing = true;
          this.handleSpeechStart();
        },
        onSpeechEnd: (audio: Float32Array) => {
          this.isCapturing = false;
          this.handleSpeechEnd(audio);
        },
        onVADMisfire: () => this.cancelUtterance(),
        // Drives the meter and live PCM; raw RMS backs up silero on quiet voices.
        onFrameProcessed: (probs, frame) => {
          const isSpeech = probs.isSpeech;
          let rms = 0;
          for (let i = 0; i < frame.length; i++) rms += frame[i] * frame[i];
          rms = Math.sqrt(rms / frame.length);
          this.watchSilence(rms);
          const rmsLevel = Math.min(1, rms / 0.3);
          const level = Math.max(isSpeech, rmsLevel * 0.8);
          this.emit('audio-level', level);

          // In-speech frames stream to the server for partials; the rest is ambient noise, dropped.
          if (this.isCapturing && this.ws?.readyState === WebSocket.OPEN) {
            // Copy: vad-web reuses the frame buffer between callbacks.
            const copy = new Float32Array(frame.length);
            copy.set(frame);
            try { this.ws.send(copy.buffer); } catch { /* ignore */ }
          }
        },
      });
      // The session ended (a dropped connection, or Stop) while the microphone was opening: release it.
      if (session !== this.session) {
        try { vad.destroy(); } catch { /* ignore */ }
        return;
      }
      this.vad = vad;
      // A mute pressed during startup holds: the library has the microphone open by now.
      if (this.muted) {
        this.syncMicTrack();
        await vad.pause();
      } else {
        await vad.start();
      }
      // The server may already have said the session is asleep ('passive').
      if (session === this.session && this.state === 'connecting') this.setState('listening');
    } catch (err) {
      if (session !== this.session) return;
      // Reword permission errors; the iOS toast alone says "an error occurred".
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        this.fail('mic_permission_denied', new Error('Microphone access was blocked. Enable mic access for this site in your browser settings.'));
      } else if (name === 'NotFoundError') {
        this.fail('mic_not_found', new Error('No microphone detected on this device.'));
      } else {
        this.fail('vad_init_failed', err);
      }
    }
  }

  private visibilityHandler: (() => void) | null = null;
  private installVisibilityResume(): void {
    if (this.visibilityHandler) return;
    this.visibilityHandler = () => {
      if (document.visibilityState === 'visible' && this.audioContext?.state === 'suspended') {
        void this.audioContext.resume().catch(() => { /* ignore */ });
      }
    };
    document.addEventListener('visibilitychange', this.visibilityHandler);
  }

  async stop(): Promise<void> {
    await this.teardown();
    this.setState('idle');
  }

  // Ends everything a session holds: the microphone, playback, the server socket, the audio context and the
  // page listener. Every way out of a session (stop, a failed start, a dropped connection) ends here.
  private async teardown(): Promise<void> {
    this.session += 1;
    try { this.vad?.destroy(); } catch { /* ignore */ }
    this.vad = null;
    this.presses = Promise.resolve();
    this.cancelPlayback();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify({ type: 'close' })); } catch { /* ignore */ }
    }
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
    // iOS: suspend, never close. A second context created later in the page
    // can stay silent forever; suspend/resume keeps output working.
    try { await this.audioContext?.suspend(); } catch { /* ignore */ }
    if (this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
  }


  private fail(detail: string, err?: unknown): void {
    const message = err instanceof Error ? err.message : String(err ?? detail);
    void this.teardown();
    this.setState('error');
    this.emit('error', `${detail}: ${message}`);
    console.error('[voice]', detail, err);
  }

  private openWebSocket(): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const token = getToken();
      if (!token) {
        reject(new Error('not authenticated'));
        return;
      }
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const url = `${proto}://${window.location.host}${this.wsUrl}?agentId=${encodeURIComponent(this.agentId)}`;
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('voice WS connect timeout'));
      }, 5000);
      ws.onopen = () => {
        clearTimeout(timer);
        // The server reads voice, speed, engines and wake words from the saved settings; it needs only the sample rate.
        try {
          ws.send(JSON.stringify({ type: 'config', pcmSampleRate: 16_000 }));
        } catch { /* ignore */ }
        resolve(ws);
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('voice WS error'));
      };
      ws.onclose = () => {
        // Still ours, so the page did not close it: the connection dropped.
        if (this.ws === ws) this.fail('connection_lost', new Error('The voice connection dropped. Anything not yet sent is lost; tap the mic to start again.'));
      };
      ws.onmessage = (ev) => this.handleWsMessage(ev);
    });
  }

  private handleWsMessage(ev: MessageEvent): void {
    if (ev.data instanceof ArrayBuffer) {
      void this.enqueuePlayback(ev.data);
      return;
    }
    let msg: { type?: string; [k: string]: unknown };
    try { msg = JSON.parse(ev.data as string); } catch { return; }
    switch (msg.type) {
      case 'voice:opened':
      case 'voice:config_ack':
        break;
      case 'voice:state':
        if (typeof msg.state === 'string' && this.state !== 'capturing') {
          // A server "listening" hint must not end "speaking" before
          // playback drains; tts_end owns that transition.
          if (msg.state === 'listening' && this.state === 'speaking' && this.scheduledSources.length > 0) break;
          this.setState(msg.state as VoiceState);
        }
        break;
      case 'voice:stt_partial':
        if (typeof msg.text === 'string') this.emit('partial-transcript', msg.text);
        break;
      case 'voice:notice':
        if (typeof msg.message === 'string' && msg.message.length > 0) {
          this.emit('notice', msg.message);
        }
        break;
      case 'voice:wake_detected': {
        const remainder = typeof msg.remainder === 'string' ? msg.remainder : null;
        this.emit('wake', {
          phrase: typeof msg.phrase === 'string' ? msg.phrase : this.wakePhrase,
          remainder,
        });
        // Chime on a bare wake only; with a remainder the agent answers, so a chime is noise.
        if (!remainder) this.playChime('/wake-chime.wav');
        break;
      }
      case 'voice:sleep_detected':
        this.emit('sleep', {
          phrase: typeof msg.phrase === 'string' ? msg.phrase : this.sleepPhrase,
        });
        // Server cancelled TTS; drop in-flight chunks too (same gate as barge-in).
        this.discardIncomingAudio = true;
        this.cancelPlayback();
        this.playChime('/sleep-chime.wav');
        break;
      case 'voice:prompt_submitted':
        // The chime marks a real submission, not a silently dropped backchannel.
        this.playChime('/prompt-sent.wav');
        if (typeof msg.replyTo === 'string') this.emit('replied', msg.replyTo);
        break;
      case 'voice:stt_final':
        if (typeof msg.text === 'string') this.emit('final-transcript', msg.text);
        this.setState('waiting');
        break;
      case 'voice:tts_start':
        // New agent reply: re-open the playback gate that barge-in shut.
        this.discardIncomingAudio = false;
        this.ttsEndPendingPlayback = false;
        this.setState('speaking');
        this.emit('tts-start');
        break;
      case 'voice:tts_end':
        this.emit('tts-end', { interrupted: msg.interrupted === true });
        // Cut off (Stop, a newer prompt, a line held back): the sound already here is not played out.
        if (msg.interrupted === true) this.cancelPlayback();
        if (this.state === 'capturing') break;
        // Always defer: tts_end can outrun the WAV chunks that arrived just
        // before it, so a now-empty queue may refill and return to speaking.
        this.ttsEndPendingPlayback = true;
        this.scheduleTtsEndTransition();
        break;
      default:
        break;
    }
  }

  private handleSpeechStart(): void {
    if (this.state === 'speaking') {
      if (!this.bargeInEnabled) {
        // The agent's TTS echoes into the mic; suppressing this start without
        // its matching end would flip the UI to transcribing mid-reply.
        this.suppressedCurrentUtterance = true;
        this.isCapturing = false;
        return;
      }
      this.discardIncomingAudio = true;
      this.cancelPlayback();
      try { this.ws?.send(JSON.stringify({ type: 'barge_in' })); } catch { /* ignore */ }
    }
    this.suppressedCurrentUtterance = false;
    this.setState('capturing');
    try { this.ws?.send(JSON.stringify({ type: 'utterance_start' })); } catch { /* ignore */ }
  }

  // What was being heard will not end as an utterance: the server is told, so it stops waiting for it.
  private cancelUtterance(): void {
    if (!this.isCapturing) return;
    this.isCapturing = false;
    try { this.ws?.send(JSON.stringify({ type: 'utterance_cancel' })); } catch { /* ignore */ }
    if (this.state === 'capturing') this.setState('listening');
  }

  private handleSpeechEnd(audio: Float32Array): void {
    if (this.suppressedCurrentUtterance) {
      this.suppressedCurrentUtterance = false;
      return;
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    // Includes the pre-speech pad, so it keeps the first words the live
    // frames (which start at onSpeechStart) miss: this is the final transcript.
    try {
      this.ws.send(JSON.stringify({ type: 'utterance_canonical' }));
      // Copy: vad-web reuses the underlying memory between callbacks.
      const copy = new Float32Array(audio.length);
      copy.set(audio);
      this.ws.send(copy.buffer);
      this.ws.send(JSON.stringify({ type: 'utterance_end', replyTo: this.replyTo() }));
    } catch (err) {
      this.fail('send_utterance_failed', err);
      return;
    }
    this.setState('transcribing');
  }

  // Chime WAVs decode once and cache per URL, played through the unlocked context.
  private chimeBuffers = new Map<string, AudioBuffer>();
  private chimeLoading = new Map<string, Promise<AudioBuffer | null>>();

  private async loadChime(url: string): Promise<AudioBuffer | null> {
    const cached = this.chimeBuffers.get(url);
    if (cached) return cached;
    const inflight = this.chimeLoading.get(url);
    if (inflight) return inflight;
    if (!this.audioContext) return null;
    const ctx = this.audioContext;
    const loading = (async () => {
      try {
        // Through lib/api even for an asset URL: one mockable network seam.
        const sent = await fetchUrl(url);
        if (!sent.ok) return null;
        const res = sent.response;
        if (!res.ok) return null;
        const buf = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(buf);
        this.chimeBuffers.set(url, decoded);
        return decoded;
      } catch {
        return null;
      } finally {
        this.chimeLoading.delete(url);
      }
    })();
    this.chimeLoading.set(url, loading);
    return loading;
  }

  private playChime(url: string): void {
    if (!this.soundEffectsEnabled) return;
    if (!this.audioContext) return;
    const ctx = this.audioContext;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => { /* ignore */ });
    }
    const session = this.session;
    void (async () => {
      const buffer = await this.loadChime(url);
      if (!buffer || session !== this.session) return;
      try {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.start(ctx.currentTime);
      } catch { /* chime is best-effort, never block on it */ }
    })();
  }

  private async enqueuePlayback(buf: ArrayBuffer): Promise<void> {
    if (!this.audioContext) return;
    // Barge-in drop: skip the chunk; re-checked after the async decode.
    if (this.discardIncomingAudio) return;
    const cuts = this.cuts;
    // iOS suspends the context on screen lock or app switch; resume first or
    // the chunk lands in a silent queue.
    if (this.audioContext.state === 'suspended') {
      try { await this.audioContext.resume(); } catch { /* ignore */ }
    }
    let audioBuffer: AudioBuffer;
    try {
      audioBuffer = await this.audioContext.decodeAudioData(buf.slice(0));
    } catch (err) {
      console.warn('[voice] decodeAudioData failed', err);
      return;
    }
    // A cut during the decode: playing on would talk over the user, or into the next session.
    if (cuts !== this.cuts) return;
    const source = this.audioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.audioContext.destination);

    const now = this.audioContext.currentTime;
    const startAt = Math.max(now, this.nextStartTime);
    source.start(startAt);
    this.nextStartTime = startAt + audioBuffer.duration;
    this.scheduledSources.push(source);
    source.onended = () => {
      const idx = this.scheduledSources.indexOf(source);
      if (idx >= 0) this.scheduledSources.splice(idx, 1);
      if (this.scheduledSources.length === 0 && this.ttsEndPendingPlayback) {
        this.ttsEndPendingPlayback = false;
        if (this.state === 'speaking') this.setState('listening');
      }
    };

    if (this.state === 'transcribing' || this.state === 'waiting' || this.state === 'listening') {
      this.setState('speaking');
    }
    if (this.ttsEndPendingPlayback) {
      this.scheduleTtsEndTransition();
    }
  }

  private cancelPlayback(): void {
    this.cuts += 1;
    for (const src of this.scheduledSources) {
      try { src.onended = null; src.stop(); } catch { /* ignore */ }
    }
    this.scheduledSources = [];
    this.ttsEndPendingPlayback = false;
    if (this.ttsEndTimeout !== null) {
      clearTimeout(this.ttsEndTimeout);
      this.ttsEndTimeout = null;
    }
    if (this.audioContext) this.nextStartTime = this.audioContext.currentTime;
  }

  // Fallback timer that leaves 'speaking' when the last chunk should be done;
  // rescheduling per call lets late chunks extend the deadline, not fire early.
  private scheduleTtsEndTransition(): void {
    if (!this.ttsEndPendingPlayback) return;
    if (!this.audioContext) {
      // No audio context to time against, so just transition.
      if (this.state === 'speaking') this.setState('listening');
      this.ttsEndPendingPlayback = false;
      return;
    }
    if (this.ttsEndTimeout !== null) clearTimeout(this.ttsEndTimeout);
    const remainingSec = Math.max(0, this.nextStartTime - this.audioContext.currentTime);
    const graceMs = 500;
    this.ttsEndTimeout = window.setTimeout(() => {
      this.ttsEndTimeout = null;
      if (!this.ttsEndPendingPlayback) return;
      this.ttsEndPendingPlayback = false;
      this.scheduledSources = [];
      if (this.state === 'speaking') this.setState('listening');
    }, remainingSec * 1000 + graceMs);
  }
}
