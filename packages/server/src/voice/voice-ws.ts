/**
 * Per-connection voice session handler, one session per socket, served on the voice WS
 * endpoint wired in gateway/server.ts.
 *   client JSON: config, utterance_start, utterance_canonical, utterance_end, utterance_cancel, barge_in, close
 *   client binary: Float32 little-endian PCM, 16kHz mono
 *   server: transcribes on utterance_end, posts the user message, pipes the agent reply text into TTS,
 *   and emits binary WAV frames (Int16 PCM in the voice's own rate) plus voice:tts_end when the stream is done.
 */

import type { WSContext } from 'hono/ws';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../config/loader.js';
import { createLogger } from '../logger.js';
import { broadcast, onBroadcast } from '../gateway/ws.js';
import { turnAnswersSpokenRequest, servedOwnerMessageIds } from '../memory/served-ask.js';
import { joinSpokenMessage, submitUserMessage } from '../gateway/routes/chat.js';
import { transcribeBuffer, pcmFloatToWav, ensureSttReady } from './stt-service.js';
import { loadVoiceSettings, HOLD_RANGES, type VoiceSettings } from './voice-settings.js';
import { isPhononDownloaded } from './model-manager.js';
import { downloadPhonon, synthesizeClauseStream, createClauseQueue, loadPhonon } from './tts-service.js';
import { recordAtDoor, recordedId } from '../agent/v2/outbound.js';
import { sanitizeForSpeech, StreamingSpeechBuffer } from './text-sanitize.js';
import { asTurn, turnStamp, type TurnStamp } from '../agent/turn-context.js';
import { HumeStreamSession } from './hume-engine.js';
import { createCueExtractor } from './cue-parser.js';
import { getDb } from '../db/connection.js';
import { markSpokenAloud } from '../memory/message-store.js';
import { markBeforeHim } from '../services/activity.js';
import { predictTurnComplete, TURN_COMPLETE_THRESHOLD, warmUpSmartTurn } from './smart-turn.js';
import { isBackchannel, isPhantom, asksQuestion } from './backchannel.js';
import type { VoiceClientFrame, VoiceServerFrame, WsEvent } from '@dojo/shared';
import { stripNoReplySentinel } from '@dojo/shared';

const logger = createLogger('voice-ws');

interface VoiceSession {
  recognizer: AbortController;
  ws: WSContext;
  userId: string;
  agentId: string;
  pcmChunks: Float32Array[];
  pcmSampleRate: number;
  unsubscribeChunk: (() => void) | null;
  activeTts: { abort: AbortController; messageId: string; bubble: string; sounded?: boolean } | null;   // `bubble`: the chat message it speaks now; `sounded`: some of it went out
  splitter: ReturnType<typeof createClauseQueue> | null;
  // Live partials: whisper runs on the in-flight buffer about every second of new audio.
  partialInFlight: boolean;
  partialLastChunkCount: number;
  lastPartialText: string;
  // Wake-word mode: while `passive`, transcripts are dropped until `wakePhrase` is heard; while active,
  // `sleepPhrase` returns to passive without submitting the utterance.
  wakeWordEnabled: boolean;
  wakePhrase: string;
  sleepPhrase: string;
  passive: boolean;
  // Application-level ping so tunnels do not close the socket during silent periods.
  pingInterval: ReturnType<typeof setInterval> | null;
  // Catches proactive agent messages (watchers, pokes) while no TTS is active and starts a TTS burst.
  unsubscribeProactive: (() => void) | null;
  /** Transcript held after a mid-thought utterance; the timer submits it unless a continuation arrives
   *  and merges with it. `stretched` marks one set to the long wait because the person was still speaking. */
  pendingTurnExtension: { transcript: string; timer: ReturnType<typeof setTimeout>; stretched: boolean } | null;
  // The utterance still to come, by number (0: none): set when it starts, cleared once its words are in hand
  // or the page calls it off.
  openUtterance: number;
  utteranceCount: number;
  // Set by 'utterance_canonical': the next binary frame is vad-web's canonical buffer (with preroll)
  // and REPLACES pcmChunks, restoring the first word the live frame stream cuts off.
  expectingCanonicalFrame: boolean;
  // Engine-agnostic handle for pushing text into the active TTS burst (set by the running burst, cleared
  // in its teardown); pushVoiceFiller uses it.
  activeBurstPush: ((text: string) => void) | null;
  /** Time (ms) of the last utterance_end processed; drops vad-web's duplicate onSpeechEnd. */
  lastUtteranceEndAt: number;
  // One-shot guard: the cloud-to-local fallback notice is sent at most once per session.
  cloudFallbackNotified: boolean;
  /** Ids of the messages this session sent: a turn serving one is read aloud here, not on another device. */
  sentIds: Set<string>;
  /** The message the next spoken prompt answers: what the page had above its box when the words ended. */
  replyTo?: string;
}

// Mark an assistant message as voice-delivered and broadcast chat:source_updated so dashboards update
// the "via voice" badge in place. Idempotent: markSpokenAloud only updates rows not yet on a channel.
function markAssistantMessageVoiced(agentId: string, messageId: string): void {
  if (!messageId) return;
  try {
    if (markSpokenAloud(messageId) > 0) {
      broadcast({ type: 'chat:source_updated', agentId, messageId, source: 'voice' });
    }
  } catch (err) {
    logger.warn('Failed to mark message as voice-delivered', {
      messageId, error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Normalizes both sides of a wake-phrase match, since whisper adds punctuation ("Hey, Dojo?"). */
function normalizeForPhrase(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Compact American Soundex. Phonetic equivalence catches whisper homophone drift on proper nouns
// (Area, Airy and Aura all give A600).
function soundex(word: string): string {
  const w = word.toUpperCase().replace(/[^A-Z]/g, '');
  if (!w) return '';
  const codes: Record<string, string> = {
    B: '1', F: '1', P: '1', V: '1',
    C: '2', G: '2', J: '2', K: '2', Q: '2', S: '2', X: '2', Z: '2',
    D: '3', T: '3',
    L: '4',
    M: '5', N: '5',
    R: '6',
  };
  let result = w[0];
  let prevCode = codes[w[0]] ?? '';
  for (let i = 1; i < w.length; i++) {
    const c = w[i];
    const code = codes[c];
    if (code) {
      if (code !== prevCode) result += code;
      prevCode = code;
    } else if (c !== 'H' && c !== 'W') {
      // Vowels (and Y) separate consonants so the same code can repeat.
      // H and W are transparent, they don't reset.
      prevCode = '';
    }
  }
  return (result + '0000').slice(0, 4);
}

// Intro words whisper often drops from a wake phrase; the core word alone still wakes, but only for
// short utterances so incidental name mentions do not trigger.
const WAKE_INTRO_WORDS = new Set(['hey', 'hi', 'yo', 'ok', 'okay', 'hello']);
const SHORT_UTTERANCE_MAX_WORDS = 3;

// The matched remainder is cut from the words as heard (case, dots, at-signs, other scripts), after the
// `used` words the phrase and anything before it took.
function afterWords(transcript: string, used: number): string {
  const last = [...transcript.matchAll(/[a-z0-9]+/gi)][used - 1];
  return last ? transcript.slice(last.index + last[0].length).replace(/^[\s\p{Pd}\p{Pe}\p{Pi}\p{Pf}.,;:!?'"\u2026]+/u, '').trim() : '';
}

// Fuzzy wake/sleep phrase matcher, cheapest tolerance first: (1) exact substring after normalization;
// (2) Soundex on each word, then substring; (3) intro-word drop, "hey <core>" matching just <core>,
// only when the utterance has at most SHORT_UTTERANCE_MAX_WORDS words.
function findPhrase(transcript: string, phrase: string): { matched: boolean; remainder: string } {
  const normT = normalizeForPhrase(transcript);
  const normP = normalizeForPhrase(phrase);
  if (!normP) return { matched: false, remainder: '' };

  // 1. Exact substring (fast path)
  const idx = normT.indexOf(normP);
  if (idx !== -1) {
    return { matched: true, remainder: afterWords(transcript, normT.slice(0, idx + normP.length).split(' ').length) };
  }

  const transcriptWords = normT.split(' ').filter(Boolean);
  const phraseWords = normP.split(' ').filter(Boolean);
  if (transcriptWords.length === 0 || phraseWords.length === 0) {
    return { matched: false, remainder: '' };
  }

  // Space-separated soundex so the phrase matches as a substring without crossing word boundaries.
  const transcriptSx = transcriptWords.map(soundex).join(' ');
  const phraseSx = phraseWords.map(soundex).join(' ');

  // 2. Phonetic substring match on the full phrase
  const sxIdx = transcriptSx.indexOf(phraseSx);
  if (sxIdx !== -1) {
    const wordsBefore = transcriptSx.slice(0, sxIdx).split(' ').length - 1;
    return { matched: true, remainder: afterWords(transcript, wordsBefore + phraseWords.length) };
  }

  // 3. Intro-word drop: a known intro word, a core word after it, and a short utterance.
  if (
    phraseWords.length >= 2 &&
    WAKE_INTRO_WORDS.has(phraseWords[0]) &&
    transcriptWords.length <= SHORT_UTTERANCE_MAX_WORDS
  ) {
    const coreWords = phraseWords.slice(1);
    const coreSx = coreWords.map(soundex).join(' ');
    const cIdx = transcriptSx.indexOf(coreSx);
    if (cIdx !== -1) {
      const wordsBefore = transcriptSx.slice(0, cIdx).split(' ').length - 1;
      return { matched: true, remainder: afterWords(transcript, wordsBefore + coreWords.length) };
    }
  }

  return { matched: false, remainder: '' };
}

const sessions = new Map<WSContext, VoiceSession>();
// A line held as a working note is never spoken: a burst speaking it is cut (watched from the first session).
let heldLineWatch: (() => void) | null = null;

// Push a filler phrase into the agent's active TTS bursts so the user is not left in silence while a
// voice turn runs tools. Returns false when no voice session of the agent has a burst running.
export function pushVoiceFiller(agentId: string, phrase: string): boolean {
  let pushed = false;
  for (const session of sessions.values()) {
    if (session.agentId !== agentId || !session.activeBurstPush || !hears(session)) continue;
    try {
      session.activeBurstPush(phrase);
      pushed = true;
    } catch { /* that burst is closing */ }
  }
  return pushed;
}

// Whether `session` reads out what answers the `served` messages: a sleeping one never does; else the one
// that sent one of them, or, when no open session did, every awake one.
function hears(session: VoiceSession, served = () => servedOwnerMessageIds(session.agentId)): boolean {
  if (session.passive) return false;
  const others = [...sessions.values()].filter((o) => o !== session && o.agentId === session.agentId && o.sentIds.size > 0);
  if (others.length === 0) return true;
  const ids = served();
  const sent = (o: VoiceSession): boolean => ids.some((id) => o.sentIds.has(id));
  return sent(session) || !others.some(sent);
}

/** A late answer, the message `messageId`, to the spoken request `askId` is spoken where it was asked, unless a burst runs there. */
export function speakLateAnswer(agentId: string, text: string, askId: string, messageId: string): void {
  for (const s of sessions.values()) if (s.agentId === agentId && !s.activeTts && hears(s, () => [askId])) startTtsForAgent(s, text, { replayEvents: [
    { type: 'chat:chunk', agentId, messageId, content: '', done: false }, { type: 'agent:status', agentId, status: 'idle' }] });
}

// Only a turn answering a spoken request is read aloud, and only where it is heard: other chunks never reach speech.
function onSpokenEvent(session: VoiceSession, handler: (event: WsEvent) => void): () => void {
  return onBroadcast((event) => {
    if (event.type === 'chat:chunk' && !(turnAnswersSpokenRequest(event.agentId) && hears(session))) return;
    handler(event);
  });
}

// What the client is told the session does when nothing is being heard or said.
const restState = (session: VoiceSession): 'passive' | 'listening' => (session.passive ? 'passive' : 'listening');

function sendJson(ws: WSContext, payload: VoiceServerFrame): void {
  try { ws.send(JSON.stringify(payload)); } catch { /* ignore */ }
}

/** False when the socket would not take it. */
function sendBinary(ws: WSContext, buf: Buffer): boolean {
  try { ws.send(buf as unknown as ArrayBuffer); return true; } catch { return false; }
}

/** Sends one burst's sound. Its one speech-out delivery row is written with the first piece that goes out, under
 *  `turn`, the turn that wrote the words: by the time they sound it may be over. */
function speechSender(session: VoiceSession, messageId: string, engine: 'local' | 'cloud', turn: () => TurnStamp): (wav: Buffer) => void {
  let recorded = false;
  return (wav) => {
    if (!sendBinary(session.ws, wav) || recorded) return;
    recorded = true;
    if (session.activeTts?.messageId === messageId) session.activeTts.sounded = true;
    recordedId(asTurn(session.agentId, turn(), () => recordAtDoor({
      outcome: 'delivered', channel: 'voice', tool: 'speech-out',
      agentId: session.agentId, recipientId: 'owner', messageId, detail: engine,
    })), `voice: ${engine} TTS spoke`, { agentId: session.agentId, messageId });
  };
}

/** The message this burst ends on was before the owner when all of it was heard: one cut short, code, or one with
 *  nothing to say aloud stays new. */
function markHeard(tts: VoiceSession['activeTts']): void {
  if (!tts?.sounded) return;
  try {
    const row = getDb().prepare('SELECT content FROM messages WHERE id = ?').get(tts.bubble) as { content: string } | undefined;
    if (row && !row.content.includes('```') && sanitizeForSpeech(row.content).trim()) markBeforeHim([tts.bubble], true);
  } catch { /* still new; the reply itself was spoken */ }
}

// Release a voice client when a reply is finished or cannot be spoken: sends the terminal tts_end +
// listening frames so the orb never hangs. Tunnels can buffer a trailing small frame, so tts_end is
// repeated (the client handler is idempotent); the repeats stop if `signal` aborts.
function releaseVoiceClient(session: VoiceSession, messageId: string, signal?: AbortSignal): void {
  sendJson(session.ws, { type: 'voice:tts_end', agentId: session.agentId, messageId });
  sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: restState(session) });
  for (let i = 1; i <= 4; i++) {
    setTimeout(() => {
      if (!signal?.aborted) sendJson(session.ws, { type: 'voice:tts_end', agentId: session.agentId, messageId });
    }, i * 120);
  }
  if (session.activeTts?.messageId === messageId) markHeard(session.activeTts);
}

// Frees a finished burst's slots on the session and re-arms the proactive watcher it had paused. A burst
// that is no longer the current one (barge-in, a newer reply) leaves its successor's slots alone.
function retireBurst(session: VoiceSession, abort: AbortController): void {
  if (session.activeTts?.abort !== abort) return;
  session.activeTts = null;
  session.activeBurstPush = null;
  if (session.unsubscribeChunk) {
    session.unsubscribeChunk();
    session.unsubscribeChunk = null;
  }
  if (sessions.has(session.ws) && !session.unsubscribeProactive) {
    session.unsubscribeProactive = subscribeProactiveWatcher(session);
  }
}

// A plain sentence the client shows as an info toast; the session goes on.
function sendNotice(session: VoiceSession, message: string): void {
  sendJson(session.ws, { type: 'voice:notice', agentId: session.agentId, message });
}

// Once per session: a transient cloud-voice failure moved this reply to the local voice.
function notifyCloudVoiceFallbackOnce(session: VoiceSession): void {
  if (session.cloudFallbackNotified) return;
  session.cloudFallbackNotified = true;
  logger.info('Cloud voice fell back to local, notifying user once', { agentId: session.agentId });
  sendNotice(session, 'Your cloud voice had a temporary problem, so this reply is playing in the local voice. It will try the cloud voice again next time.');
}

export function verifyAndOpenVoiceSession(ws: WSContext, token: string | null, agentId: string | null): boolean {
  if (!token) {
    logger.warn('Voice WS rejected: no token');
    ws.close(1008, 'Authentication required');
    return false;
  }
  if (!agentId) {
    logger.warn('Voice WS rejected: no agentId');
    ws.close(1008, 'agentId query param required');
    return false;
  }

  try {
    const payload = jwt.verify(token, getJwtSecret()) as { userId: string };
    const saved = loadVoiceSettings();
    const session: VoiceSession = {
      recognizer: new AbortController(),
      ws,
      userId: payload.userId,
      agentId,
      pcmChunks: [],
      pcmSampleRate: 16_000,
      unsubscribeChunk: null,
      activeTts: null,
      splitter: null,
      partialInFlight: false,
      partialLastChunkCount: 0,
      lastPartialText: '',
      wakeWordEnabled: saved.wakeWordEnabled,
      wakePhrase: saved.wakePhrase,
      sleepPhrase: saved.sleepPhrase,
      // Passive only while wake-word mode is on.
      passive: saved.wakeWordEnabled,
      pingInterval: null,
      unsubscribeProactive: null,
      pendingTurnExtension: null,
      openUtterance: 0,
      utteranceCount: 0,
      expectingCanonicalFrame: false,
      activeBurstPush: null,
      lastUtteranceEndAt: 0,
      cloudFallbackNotified: false,
      sentIds: new Set(),
    };
    sessions.set(ws, session);
    heldLineWatch ??= onBroadcast((event) => {
      if (event.type !== 'chat:workingnote') return;
      for (const s of sessions.values()) if (s.agentId === event.agentId && s.activeTts?.bubble === event.messageId) stopSpeaking(s);
    });
    // Heartbeat every 25s, under typical tunnel and proxy idle timeouts (Cloudflare, nginx's 30s).
    session.pingInterval = setInterval(() => {
      try { sendJson(ws, { type: 'voice:ping', ts: Date.now() }); } catch { /* ignore */ }
    }, 25_000);
    logger.info('Voice session opened', {
      userId: payload.userId, agentId, voice: saved.voice, sttModel: saved.sttModel,
      wakeWordEnabled: saved.wakeWordEnabled, passive: session.passive,
    });
    sendJson(ws, {
      type: 'voice:opened', agentId,
      voice: saved.voice, speed: saved.speed, sttModel: saved.sttModel,
      wakeWordEnabled: saved.wakeWordEnabled, passive: session.passive,
    });
    if (session.passive) {
      sendJson(ws, { type: 'voice:state', agentId, state: 'passive' });
    }

    // Pre-warm STT and TTS during the first utterance: first load is slow (whisper-server, a
    // missing voice model), so waiting for the reply text would miss the whole first response.
    void ensureSttReady(saved.sttModel, session.recognizer.signal).catch((err) => {
      logger.warn('STT preload failed', { error: err instanceof Error ? err.message : String(err) });
    });
    if (saved.ttsEngine !== 'cloud') void loadPhonon().catch(() => { /* logged there; each sentence says why */ });
    else if (!isPhononDownloaded()) void downloadPhonon().catch(() => {});
    // Preload Smart Turn; until ready the turn gate uses the conjunction heuristic.
    void warmUpSmartTurn();
    // A spoken turn with no burst waiting (a continuation, a late answer) is read aloud too.
    session.unsubscribeProactive = subscribeProactiveWatcher(session);
    return true;
  } catch (err) {
    closeVoiceSession(ws);
    logger.warn('Voice WS rejected: bad token', { error: err instanceof Error ? err.message : String(err) });
    ws.close(1008, 'Invalid token');
    return false;
  }
}

export function closeVoiceSession(ws: WSContext): void {
  const session = sessions.get(ws);
  if (!session) return;
  session.recognizer.abort();
  if (session.unsubscribeChunk) session.unsubscribeChunk();
  if (session.unsubscribeProactive) session.unsubscribeProactive();
  if (session.activeTts) session.activeTts.abort.abort();
  if (session.splitter) { try { session.splitter.close(); } catch { /* ignore */ } }
  if (session.pingInterval) clearInterval(session.pingInterval);
  dropHeld(session);
  sessions.delete(ws);
  logger.info('Voice session closed', { userId: session.userId, agentId: session.agentId });
}

/** Ends every voice session and its socket. */
export function closeVoiceSockets(): void {
  for (const ws of [...sessions.keys()]) {
    closeVoiceSession(ws);
    try { ws.close(1001, 'Signed out'); } catch { /* already gone */ }
  }
}

export async function handleVoiceMessage(ws: WSContext, data: string | ArrayBuffer | Buffer): Promise<void> {
  const session = sessions.get(ws);
  if (!session) return;

  if (data instanceof ArrayBuffer || Buffer.isBuffer(data)) {
    const ab = Buffer.isBuffer(data) ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data;
    const f32 = new Float32Array(ab);
    // After utterance_canonical this frame is the full vad-web buffer (with pre-speech padding): it
    // replaces the live frames and triggers no partial, since utterance_end follows.
    if (session.expectingCanonicalFrame) {
      session.expectingCanonicalFrame = false;
      session.pcmChunks = [f32];
      session.partialLastChunkCount = session.pcmChunks.length;
      return;
    }
    session.pcmChunks.push(f32);
    // Start a partial transcription once enough new audio arrived; it no-ops while one is in flight.
    if (session.pcmChunks.length - session.partialLastChunkCount >= PARTIAL_TRANSCRIBE_EVERY_CHUNKS) {
      void runPartialTranscribe(session);
    }
    return;
  }

  let msg: VoiceClientFrame;
  try {
    msg = JSON.parse(data as string);
  } catch {
    logger.warn('Voice WS got invalid JSON', { sample: String(data).slice(0, 80) });
    return;
  }

  switch (msg.type) {
    case 'config': {
      // Voice, speed and engines come from the saved settings (read per reply and utterance), not the page.
      const rate = msg.pcmSampleRate;
      if (typeof rate === 'number' && rate >= 8_000 && rate <= 48_000) session.pcmSampleRate = rate;
      sendJson(ws, { type: 'voice:config_ack', ...loadVoiceSettings(), passive: session.passive });
      return;
    }

    case 'utterance_start': {
      // Speaking again during a mid-thought hold: the held words wait longer for this utterance to end,
      // and still go if it never does.
      session.openUtterance = ++session.utteranceCount;
      const held = session.pendingTurnExtension;
      if (held) holdTranscript(session, held.transcript, SPEAKING_AGAIN_HOLD_MS);
      session.pcmChunks = [];
      session.partialLastChunkCount = 0;
      session.lastPartialText = '';
      session.expectingCanonicalFrame = false;
      sendJson(ws, { type: 'voice:state', agentId: session.agentId, state: 'capturing' });
      return;
    }

    case 'utterance_canonical': {
      // The next binary frame replaces pcmChunks (see expectingCanonicalFrame).
      session.expectingCanonicalFrame = true;
      return;
    }

    case 'utterance_end': {
      // A duplicate end signal returns before any held words are touched.
      const nowMs = Date.now();
      if (nowMs - session.lastUtteranceEndAt < DOUBLE_FIRE_GUARD_MS) {
        logger.debug('Dropping duplicate utterance_end (vad double-fire)', {
          agentId: session.agentId, gapMs: nowMs - session.lastUtteranceEndAt,
        });
        session.pcmChunks = [];
        return;
      }
      session.lastUtteranceEndAt = nowMs;
      session.replyTo = typeof msg.replyTo === 'string' ? msg.replyTo : undefined;
      await handleUtteranceEnd(session);
      releaseStretchedHold(session);
      return;
    }

    // The page heard no utterance after all (a cough, a mute in mid-word).
    case 'utterance_cancel': {
      session.openUtterance = 0;
      session.pcmChunks = [];
      session.expectingCanonicalFrame = false;
      releaseStretchedHold(session);
      sendJson(ws, { type: 'voice:state', agentId: session.agentId, state: restState(session) });
      return;
    }

    case 'barge_in': {
      bargeIn(session);
      return;
    }

    case 'close': {
      try { ws.close(1000, 'client requested close'); } catch { /* ignore */ }
      return;
    }

    default:
      logger.debug('Voice WS unknown control message', { type: (msg as { type?: string }).type });
  }
}

// About one second of new audio (~30 vad-web frames) per partial transcription.
const PARTIAL_TRANSCRIBE_EVERY_CHUNKS = 30;
// Whisper hallucinates on very short audio; skip partials until half a second is buffered.
const PARTIAL_MIN_SAMPLES = 16_000 * 0.5;

// Fire-and-forget partial transcription of the buffer so far. Snapshots without draining, so the final
// pass still sees the whole recording; one in flight per session, later chunks wait for the next tick.
async function runPartialTranscribe(session: VoiceSession): Promise<void> {
  if (session.partialInFlight) return;
  if (session.pcmChunks.length === 0) return;
  session.partialInFlight = true;
  session.partialLastChunkCount = session.pcmChunks.length;
  const utterance = session.pcmChunks;
  try {
    const pcm = concatPcm(utterance); // snapshot, not drain
    if (pcm.length < PARTIAL_MIN_SAMPLES) return;
    const wav = pcmFloatToWav(pcm, session.pcmSampleRate);
    const result = await transcribeBuffer(wav, { session: session.recognizer.signal, modelKey: loadVoiceSettings().sttModel });
    const text = result.text.trim();
    // The utterance ended (its chunks were taken) while this ran: a late partial is not live text.
    if (session.pcmChunks !== utterance || !text || text === session.lastPartialText) return;
    session.lastPartialText = text;
    sendJson(session.ws, {
      type: 'voice:stt_partial',
      agentId: session.agentId,
      text,
    });
  } catch (err) {
    // Partials are best-effort, quietly skip on failure.
    logger.debug('Partial transcribe failed', { error: err instanceof Error ? err.message : String(err) });
  } finally {
    session.partialInFlight = false;
  }
}

function concatPcm(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

// Turn-taking fallback: when the final transcript ends on a continuing conjunction, hold it for another
// TURN_EXTENSION_MS so a continuation can merge into one turn. Final transcripts only, never partials,
// whose endings flicker.
const TURN_TAKING_CONJUNCTIONS = new Set(['and', 'but', 'so', 'because', 'or']);
const TURN_EXTENSION_MS = 500;

// vad-web double-fires onSpeechEnd ~10-15 ms apart; end signals inside this window are coalesced.
const DOUBLE_FIRE_GUARD_MS = 250;

// Transcription budget: a cold-engine boot allowance, plus a generous grant per second of audio (a bound
// on a wedge, not a performance target), capped so a wedged engine cannot hold the session forever.
const TRANSCRIBE_BOOT_ALLOWANCE_MS = 30_000;
const TRANSCRIBE_MS_PER_AUDIO_SECOND = 2_000;
const TRANSCRIBE_MAX_MS = 10 * 60_000;

/** How long one recording's transcription may take; exported so its test uses the real arithmetic. */
export function transcribeBudgetMsFor(pcmLength: number, sampleRate: number): number {
  const audioSeconds = sampleRate > 0 ? pcmLength / sampleRate : 0;
  return Math.min(
    TRANSCRIBE_BOOT_ALLOWANCE_MS + Math.ceil(audioSeconds) * TRANSCRIBE_MS_PER_AUDIO_SECOND,
    TRANSCRIBE_MAX_MS,
  );
}

function smartTurnHoldMs(pComplete: number, threshold: number, patience: VoiceSettings['turnPatience']): number {
  const { min, max } = HOLD_RANGES[patience];
  // frac = 0 at the threshold (barely incomplete), 1 at p=0 (certain mid-thought).
  const frac = Math.max(0, Math.min(1, (threshold - pComplete) / Math.max(threshold, 1e-6)));
  return Math.round(min + frac * (max - min));
}

// How long held words wait once the person speaks again, for that utterance to end and merge.
const SPEAKING_AGAIN_HOLD_MS = 15_000;

/** Forgets the held words, so their timer never sends them. */
function dropHeld(session: VoiceSession): void {
  if (session.pendingTurnExtension) clearTimeout(session.pendingTurnExtension.timer);
  session.pendingTurnExtension = null;
}

// Hold a transcript for `holdMs` (longer while the person is speaking), replacing any earlier hold; the timer
// submits it unless a continuation merges into it first.
function holdTranscript(session: VoiceSession, transcript: string, holdMs: number): void {
  dropHeld(session);
  if (!sessions.has(session.ws)) return;   // closed while the words were being turned into text
  const timer = setTimeout(() => {
    if (session.pendingTurnExtension?.timer !== timer) return;
    session.pendingTurnExtension = null;
    void submitTranscriptAndStartTts(session, transcript);
  }, session.openUtterance ? SPEAKING_AGAIN_HOLD_MS : holdMs);
  session.pendingTurnExtension = { transcript, timer, stretched: session.openUtterance !== 0 };
}

// Nobody is speaking any more and nothing was merged into a stretched hold: its words go after the usual wait.
function releaseStretchedHold(session: VoiceSession): void {
  const held = session.pendingTurnExtension;
  if (held?.stretched && !session.openUtterance) holdTranscript(session, held.transcript, TURN_EXTENSION_MS);
}

// Merge a held transcript with a continuation, collapsing the case where both are the SAME utterance
// (a double-fire past the time guard) so words are not repeated.
function mergeHeldTranscript(held: string, next: string): string {
  const h = held.trim();
  const n = next.trim();
  if (!h) return n;
  if (!n) return h;
  const norm = (s: string) => s.toLowerCase().replace(/[.,!?;:]+$/g, '').trim();
  const nh = norm(h);
  const nn = norm(n);
  if (nh === nn) return n.length >= h.length ? n : h; // exact duplicate → keep one
  if (nn.startsWith(nh)) return n;                    // next already contains held
  if (nh.startsWith(nn)) return h;                    // held already contains next
  return `${h} ${n}`.trim();                          // genuine continuation
}

function endsWithUnfinishedConjunction(transcript: string): boolean {
  const cleaned = transcript.trim().replace(/[.!?,;:]+$/g, '').toLowerCase();
  if (!cleaned) return false;
  const lastWord = cleaned.split(/\s+/).pop() ?? '';
  return TURN_TAKING_CONJUNCTIONS.has(lastWord);
}

// Carve-out for the backchannel filter: when the agent's latest owner-lane message from the last 60s ends
// with `?`, a short "yeah" or "ok" is a real answer and is submitted. The window keeps a stale question
// from staying open.
function lastAssistantWasQuestion(agentId: string): boolean {
  try {
    const row = getDb().prepare(`
      SELECT content
      FROM messages
      WHERE agent_id = ?
        AND role = 'assistant'
        -- Only what was said to the owner here counts: not a peer agent, not another channel.
        AND lane = 'owner'
        AND COALESCE(channel, '') IN ('', 'dashboard', 'voice')
        AND content IS NOT NULL
        AND content <> ''
        AND created_at > ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get(agentId, Date.now() - 60_000) as { content: string } | undefined;
    if (!row?.content) return false;
    let text = row.content;
    if (text.startsWith('[')) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) {
          text = parsed
            .filter((b: { type?: string }) => b?.type === 'text')
            .map((b: { text?: string }) => b.text ?? '')
            .join(' ');
        }
      } catch { /* not JSON, treat as text */ }
    }
    return asksQuestion(text);
  } catch {
    return false;
  }
}

async function handleUtteranceEnd(session: VoiceSession): Promise<void> {
  const chunks = session.pcmChunks;
  session.pcmChunks = [];
  session.partialLastChunkCount = 0;
  session.lastPartialText = '';
  const ending = session.openUtterance;
  // A newer utterance that started meanwhile stays open.
  const inHand = (): void => { if (session.openUtterance === ending) session.openUtterance = 0; };
  const pcm = concatPcm(chunks);
  if (pcm.length < session.pcmSampleRate / 4) {
    inHand();
    logger.debug('Dropping tiny utterance', { samples: pcm.length });
    sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: restState(session) });
    return;
  }

  // Run semantic end-of-turn detection in parallel with STT; null when the model is unavailable (then the
  // lexical-conjunction heuristic decides).
  const turnCompletePromise = predictTurnComplete(pcm, session.pcmSampleRate);

  sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: 'transcribing' });
  const wav = pcmFloatToWav(pcm, session.pcmSampleRate);

  // The budget scales with the audio: pcmChunks was cleared above, so a timeout would lose the user's
  // fully captured speech.
  const audioSeconds = pcm.length / session.pcmSampleRate;
  const transcribeBudgetMs = transcribeBudgetMsFor(pcm.length, session.pcmSampleRate);
  const settings = loadVoiceSettings();
  const runTranscribe = () => Promise.race([
    transcribeBuffer(wav, { session: session.recognizer.signal, modelKey: settings.sttModel }),
    new Promise<never>((_, reject) =>
      setTimeout(
        // The reason carries both numbers so the bound is visibly sized for the recording.
        () => reject(new Error(
          `transcribe_timeout (${Math.round(transcribeBudgetMs / 1000)}s for `
          + `${Math.round(audioSeconds)}s of audio): STT engine not ready`,
        )),
        transcribeBudgetMs,
      ),
    ),
  ]);
  let transcript: string;
  let durationMs: number;
  try {
    const result = await runTranscribe();
    transcript = result.text.trim();
    durationMs = result.durationMs;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Transcription failed', { error: msg }, session.agentId);
    sendNotice(session, msg.includes('timeout')
      ? 'Turning your words into text took too long, so nothing was sent. Please say it again.'
      : 'Your words could not be turned into text, so nothing was sent. Please say it again.');
    sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: restState(session) });
    return;
  } finally {
    inHand();
  }

  if (!transcript) {
    sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: restState(session) });
    return;
  }

  // Always show the user what we heard, even if we're about to suppress it.
  sendJson(session.ws, { type: 'voice:stt_final', agentId: session.agentId, text: transcript, durationMs });

  // ── Wake word / Sleep word handling (passive ↔ active transitions) ──
  if (session.wakeWordEnabled) {
    if (session.passive) {
      const { matched, remainder } = findPhrase(transcript, session.wakePhrase);
      if (!matched) {
        logger.debug('Passive mode, no wake phrase, dropping transcript', { agentId: session.agentId, transcript });
        sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: 'passive' });
        return;
      }
      session.passive = false;
      logger.debug('Wake phrase detected', { agentId: session.agentId, phrase: session.wakePhrase, remainder: remainder.slice(0, 80) });
      sendJson(session.ws, {
        type: 'voice:wake_detected', agentId: session.agentId,
        phrase: session.wakePhrase, remainder: remainder || null,
      });
      if (!remainder) {
        // Bare wake call, wait for the user's actual prompt next utterance.
        sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: 'listening' });
        return;
      }
      transcript = remainder;
    } else {
      const { matched } = findPhrase(transcript, session.sleepPhrase);
      if (matched) {
        session.passive = true;
        logger.info('Sleep phrase detected', { agentId: session.agentId, phrase: session.sleepPhrase });
        sendJson(session.ws, {
          type: 'voice:sleep_detected', agentId: session.agentId,
          phrase: session.sleepPhrase,
        });
        sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: 'passive' });
        // Held words and speech in flight both end here: sleep means "shut up".
        dropHeld(session);
        stopSpeaking(session);
        return;
      }
    }
  }

  // Backchannel filter: short acknowledgments or a phantom phrase are not prompts, go back to listening with no LLM call.
  // Exception: right after the agent asked a question, a short answer IS the answer.
  if (isPhantom(transcript) || (isBackchannel(transcript) && !lastAssistantWasQuestion(session.agentId))) {
    logger.debug('Backchannel detected, not submitting as prompt', { agentId: session.agentId, transcript });
    sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: 'listening' });
    return;
  }

  // If a previous utterance is held by the extension timer, merge it with this one and clear the timer,
  // so a mid-thought pause the VAD split into two utterance_ends lands as one turn.
  if (session.pendingTurnExtension) {
    transcript = mergeHeldTranscript(session.pendingTurnExtension.transcript, transcript);
    dropHeld(session);
  }

  // Smart Turn predicts acoustically whether the user finished: it holds mid-thought pauses that do not
  // end on a conjunction and submits at once when the user is done, even after "and". The conjunction
  // heuristic applies only when the model is unavailable (null). The timer submits a held transcript
  // unless a continuation merges into it first.
  const threshold = TURN_COMPLETE_THRESHOLD;
  const turnComplete = await turnCompletePromise;
  // Words that sound finished wait too while the person is already speaking again.
  const holdForContinuation = session.openUtterance !== 0 || (turnComplete !== null
    ? turnComplete < threshold
    : endsWithUnfinishedConjunction(transcript));
  const holdMs = turnComplete !== null ? smartTurnHoldMs(turnComplete, threshold, settings.turnPatience) : TURN_EXTENSION_MS;

  logger.debug('Smart Turn decision', {
    agentId: session.agentId, pComplete: turnComplete, threshold,
    hold: holdForContinuation, holdMs: holdForContinuation ? holdMs : undefined,
  });

  if (holdForContinuation) {
    logger.debug('Holding transcript, turn looks unfinished', {
      agentId: session.agentId, transcript, holdMs,
      reason: turnComplete !== null ? `smart-turn p=${turnComplete.toFixed(3)}` : 'conjunction',
    });
    sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: 'listening' });
    holdTranscript(session, transcript, holdMs);
    return;
  }

  await submitTranscriptAndStartTts(session, transcript);
}

// Submit a final voice transcript through the chat pipeline and start TTS for the agent's reply. Used by
// the normal end-of-turn path and the turn-extension timer.
async function submitTranscriptAndStartTts(session: VoiceSession, transcript: string): Promise<void> {
  if (!sessions.has(session.ws)) return;
  // source='voice' so the dashboard shows a mic icon on this user bubble.
  const replyTo = session.replyTo;
  // A piece of the thought the agent has not begun to read joins the message sent before it.
  const last = replyTo ? undefined : [...session.sentIds].at(-1);
  let submit = last && joinSpokenMessage(session.agentId, last, (soFar) => mergeHeldTranscript(soFar, transcript))
    ? { ok: true, messageId: last }
    : await submitUserMessage(session.agentId, transcript, undefined, 'voice', undefined, replyTo);
  // A reference that cannot be taken never costs him his words: they go without it.
  if (!submit.ok && replyTo) submit = await submitUserMessage(session.agentId, transcript, undefined, 'voice');
  // The session was closed meanwhile: nobody is there to hear a reply.
  if (!sessions.has(session.ws)) return;
  if (!submit.ok) {
    sendNotice(session, `Your message could not be sent: ${submit.error}`);
    sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: restState(session) });
    return;
  }
  session.sentIds.add(submit.messageId!);

  // Tells the client the prompt was submitted (not dropped as a backchannel or wake-only utterance).
  sendJson(session.ws, { type: 'voice:prompt_submitted', agentId: session.agentId, replyTo });

  startTtsForAgent(session);
}

// Strip engine control markers (such as `[no-reply]`) from TTS text: they are routing signals, and a
// cloud engine would improvise words for a bare one.
function stripEngineControlMarkers(text: string): string {
  if (!text) return text;
  // stripNoReplySentinel is shared with the engine so both agree on what the sentinel looks like.
  // Runs of spaces are collapsed afterwards. The probe letter makes a mark that ends the chunk leave its
  // word-gap space, so the next chunk's first word does not glue to this one's last.
  return stripNoReplySentinel(`${text}x`).slice(0, -1).replace(/ {2,}/g, ' ');
}

// Holds back text from an unmatched `[` until its `]` arrives: control markers like `[no-reply]` stream in
// pieces and a per-chunk strip would miss them. `rest` hands over what is still held, verbatim.
function createBracketHold(): { take(raw: string): string; rest(): string } {
  let held = '';
  return {
    take(raw) {
      const combined = held + raw;
      let depth = 0;
      let holdFrom = -1;
      for (let i = 0; i < combined.length; i++) {
        if (combined[i] === '[') {
          if (depth === 0) holdFrom = i;
          depth++;
        } else if (combined[i] === ']') {
          if (depth > 0) depth--;
          if (depth === 0) holdFrom = -1;
        }
      }
      held = holdFrom >= 0 ? combined.slice(holdFrom) : '';
      return combined.slice(0, combined.length - held.length);
    },
    rest() {
      const tail = held;
      held = '';
      return tail;
    },
  };
}

// Open a TTS burst for the agent's chat:chunk stream. Called after a voice prompt is submitted, and by
// subscribeProactiveWatcher with the first chunk as `initialContent` (the burst listener only sees later
// broadcasts).
function startTtsForAgent(
  session: VoiceSession,
  initialContent?: string,
  opts?: { forceLocal?: boolean; replayEvents?: WsEvent[]; turn?: TurnStamp },
): void {
  // A burst still running is cut with its end signal, as a barge-in is; then the proactive watcher pauses for this one.
  stopSpeaking(session);
  if (session.unsubscribeProactive) {
    session.unsubscribeProactive();
    session.unsubscribeProactive = null;
  }

  // Cloud (Hume) streams differently (one socket per turn, no clause queue) so it has its own handler.
  // forceLocal re-drives THIS burst through local after a transient cloud failure; the next burst reads
  // the saved engine again.
  const settings = loadVoiceSettings();
  if (settings.ttsEngine === 'cloud' && !opts?.forceLocal) {
    startCloudTtsBurst(session, settings, initialContent, opts?.replayEvents);
    return;
  }

  // One sentence at a time, so the first is heard while the rest is still being written.
  const splitter = createClauseQueue();
  session.splitter = splitter;
  const sanitizer = new StreamingSpeechBuffer();

  const abort = new AbortController();
  const messageId = `tts-${Date.now()}`;
  session.activeTts = { abort, messageId, bubble: '' };

  let started = false;
  // Guards the empty-reply terminal emit: a turn with nothing speakable never starts streaming, so the
  // completion block never releases the client. Emitted once, and only if synthesis never started.
  let terminalEmitted = false;
  let sentenceCount = 0;
  let turn: TurnStamp;
  const sendSpeech = speechSender(session, messageId, 'local', () => turn);
  const startStreaming = () => {
    if (started) return;
    started = true;
    turn = opts?.turn ?? turnStamp(session.agentId);
    logger.info('TTS streaming started', { agentId: session.agentId, messageId, voice: settings.voice });
    if (opts?.forceLocal) notifyCloudVoiceFallbackOnce(session);
    sendJson(session.ws, { type: 'voice:tts_start', agentId: session.agentId, messageId });
    sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: 'speaking' });
    void (async () => {
      try {
        for await (const chunk of synthesizeClauseStream(splitter, settings.voice, settings.speed, abort.signal)) {
          if (abort.signal.aborted) break;
          sentenceCount++;
          logger.debug('TTS sentence sent', {
            agentId: session.agentId,
            messageId,
            n: sentenceCount,
            samples: chunk.pcm.length,
          });
          const wavBuf = pcmFloatToWav(chunk.pcm, chunk.sampleRate);
          sendSpeech(wavBuf);
        }
        if (!abort.signal.aborted) {
          logger.info('Voice TTS: sending tts_end after splitter drained', {
            agentId: session.agentId, messageId, sentences: sentenceCount,
          });
          releaseVoiceClient(session, messageId, abort.signal);
        }
      } catch (err) {
        logger.error('TTS stream failed', { error: err instanceof Error ? err.message : String(err) }, session.agentId);
        // The failure has its own row, so a sentence already sent does not stand for the whole reply.
        recordedId(asTurn(session.agentId, turn, () => recordAtDoor({
          outcome: 'failed', channel: 'voice', tool: 'speech-out',
          agentId: session.agentId, recipientId: 'owner', messageId,
          detail: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        })), 'voice: local TTS failed', { agentId: session.agentId, messageId });
        sendNotice(session, 'This reply could not be spoken in full. All of it is in the chat.');
        sendJson(session.ws, { type: 'voice:tts_end', agentId: session.agentId, messageId });
      } finally {
        endBurst();
      }
    })();
  };
  // Frees this burst once it is over, spoken or not: its timer, its splitter slot and its session slots.
  const endBurst = (): void => { cancelQuietTimer(); if (session.splitter === splitter) session.splitter = null; retireBurst(session, abort); };

  // Send the terminal tts_end + listening that the completion block would, only when synthesis never
  // started (empty, marker-only or tool-only reply). The !started guard is load-bearing: once synthesis
  // started the completion block owns the transition. Barge-in aborts first, so abort.signal.aborted
  // short-circuits.
  const emitTerminalIfNeverStarted = (): void => {
    if (started || terminalEmitted || abort.signal.aborted) return;
    terminalEmitted = true;
    logger.info('Voice TTS: empty reply, releasing client (synthesis never started)', {
      agentId: session.agentId, messageId,
    });
    releaseVoiceClient(session, messageId, abort.signal);
    endBurst();
  };

  // chat:chunk fires done:true after EVERY model call, so done must not close the splitter:
  //   - content: through StreamingSpeechBuffer (strips markdown, summarizes URLs/paths) into the splitter.
  //   - done: flush the sanitized tail, so audio starts as soon as a bubble completes.
  //   - agent:status idle: close the splitter for good.
  // Safety net: close after QUIET_CLOSE_MS of quiet with no tools in flight (cancelled on chat:tool_call,
  // re-armed after the last chat:tool_result once a done was seen), for when agent:status is dropped.
  let bubbleCount = 0;
  let bubbleChars = 0;
  const QUIET_CLOSE_MS = 4000;
  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  let toolsInFlight = 0;
  let bubbleDoneSeen = false;
  const armQuietTimer = () => {
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      if (abort.signal.aborted) return;
      logger.info('Voice TTS: closing splitter after 4s of chat-chunk quiet', {
        agentId: session.agentId, messageId,
      });
      const tail = sanitizer.flushUnsafe();
      if (tail) { splitter.push(tail); startStreaming(); }
      try { splitter.close(); } catch { /* ignore */ }
      // Reached with synthesis never started (idle dropped, empty reply): release the waiting client.
      emitTerminalIfNeverStarted();
    }, QUIET_CLOSE_MS);
  };
  const cancelQuietTimer = () => {
    if (quietTimer) { clearTimeout(quietTimer); quietTimer = null; }
  };
  const maybeArmQuietTimer = () => {
    // Arm only when the bubble is done and no tools are running.
    if (bubbleDoneSeen && toolsInFlight === 0) armQuietTimer();
  };
  abort.signal.addEventListener('abort', cancelQuietTimer, { once: true });
  // Strip a stray ((deliver: ...)) cue so it is not read aloud (only the cloud path uses it).
  const cueExtractor = createCueExtractor();
  const brackets = createBracketHold();
  const speakText = (text: string): void => {
    const stripped = stripEngineControlMarkers(text);
    if (stripped.length === 0) return;
    const { content } = cueExtractor.consume(stripped);
    if (content.length === 0) return;
    const sentences = sanitizer.pushSentences(content);
    if (sentences.length > 0) {
      splitter.push(...sentences);
      startStreaming();
    }
  };
  const pushContent = (raw: string): void => speakText(brackets.take(raw));
  // Engine-agnostic push handle. It must go through pushContent, not splitter.push: only pushContent
  // calls startStreaming, and it also runs the sanitizer and bracket buffer on the filler text.
  session.activeBurstPush = (text: string) => {
    // A filler is no part of a reply, so the next words may still open with a cue.
    // The line end has it spoken now rather than with the next words.
    try { pushContent(`${text}\n`); cueExtractor.flush(); } catch { /* burst already torn down */ }
  };

  // Proactive path: push the watcher's first chunk through the sanitizer and splitter before subscribing,
  // since its live broadcast already fired.
  if (initialContent) {
    bubbleChars += initialContent.length;
    pushContent(initialContent);
  }
  const handleLocalEvent = (event: WsEvent): void => {
    if (abort.signal.aborted) return;
    if (event.type === 'chat:chunk') {
      if (event.agentId !== session.agentId) return;
      if (session.activeTts) session.activeTts.bubble = event.messageId;
      // New content is activity: cancel any pending close until the next done.
      cancelQuietTimer();
      if (event.content) {
        bubbleChars += event.content.length;
        bubbleDoneSeen = false;  // new content means this bubble isn't done anymore
        pushContent(event.content);
      }
      if (event.done) {
        bubbleCount++;
        // Stamp the message voice-delivered on `done`, not in the content branch: loop.ts INSERTs the row
        // after streaming completes, so earlier the UPDATE would match nothing.
        markAssistantMessageVoiced(session.agentId, event.messageId);
        // Flush text held back after an unclosed `[` (complete markers were stripped in pushContent).
        speakText(brackets.rest());
        // Release an unclosed ((deliver: ...)) cue as normal speech (it was not a real cue), before the
        // sanitizer flush so it lands in this bubble's tail.
        const cueTail = cueExtractor.flush();
        if (cueTail.content.length > 0) {
          const cueSentences = sanitizer.pushSentences(cueTail.content);
          if (cueSentences.length > 0) {
            splitter.push(...cueSentences);
            startStreaming();
          }
        }
        // Flush the bubble's tail past the last sentence end so audio starts even without final
        // punctuation.
        const tail = sanitizer.flushUnsafe();
        if (tail) {
          splitter.push(tail);
          startStreaming();
        }
        logger.debug('Voice bubble done, flushed splitter', {
          agentId: session.agentId,
          bubble: bubbleCount,
          textChars: bubbleChars,
        });
        bubbleChars = 0;
        bubbleDoneSeen = true;
        maybeArmQuietTimer();
      }
      return;
    }
    if (event.type === 'chat:tool_call') {
      if (event.agentId !== session.agentId) return;
      toolsInFlight++;
      cancelQuietTimer();
      return;
    }
    if (event.type === 'chat:tool_result') {
      if (event.agentId !== session.agentId) return;
      toolsInFlight = Math.max(0, toolsInFlight - 1);
      // Re-arm to cover a post-tool model call that never produces another bubble.
      maybeArmQuietTimer();
      return;
    }
    if (event.type === 'agent:status') {
      if (event.agentId !== session.agentId) return;
      if (event.status === 'idle') {
        logger.info('Voice TTS: closing splitter on agent:status idle', {
          agentId: session.agentId, messageId,
        });
        cancelQuietTimer();
        const tail = sanitizer.flushUnsafe();
        if (tail) { splitter.push(tail); startStreaming(); }
        try { splitter.close(); } catch { /* ignore */ }
        // Releases the client when nothing speakable was produced (no-op once synthesis started).
        emitTerminalIfNeverStarted();
      }
      return;
    }
    if (event.type === 'chat:error') {
      if (event.agentId !== session.agentId) return;
      try { splitter.close(); } catch { /* ignore */ }
      emitTerminalIfNeverStarted();
      return;
    }
  };
  const unsubscribe = onSpokenEvent(session, handleLocalEvent);
  session.unsubscribeChunk = unsubscribe;
  // Cloud fallback re-drive: replay the chat events the cloud burst buffered during its failed open, in
  // order, so the local burst speaks the whole reply. Synchronous after subscribing, so no live event
  // interleaves.
  if (opts?.replayEvents) {
    for (const e of opts.replayEvents) handleLocalEvent(e);
  }
}

/**
 * Cloud (Hume) TTS burst: same lifecycle as the local burst (chat:chunk, agent:status idle, quiet-timer
 * fallback) but one HumeStreamSession socket per burst, flushed at sentence boundaries. A leading
 * ((deliver: ...)) cue becomes the turn's description. A failed open or a mid-reply failure re-drives the
 * unspoken rest of the reply through local (the next reply tries cloud again).
 */
function startCloudTtsBurst(
  session: VoiceSession, settings: VoiceSettings, initialContent?: string, replayEvents: WsEvent[] = [],
): void {
  const abort = new AbortController();
  const messageId = `tts-cloud-${Date.now()}`;
  session.activeTts = { abort, messageId, bubble: '' };

  const sanitizer = new StreamingSpeechBuffer();
  const cueExtractor = createCueExtractor();

  const hume = new HumeStreamSession({
    voiceId: settings.cloudVoice,
    voiceProvider: settings.cloudVoiceProvider,
    description: settings.cloudDescription ?? undefined,
    speed: settings.cloudSpeed,
    agentId: session.agentId,
  });
  // Engine-agnostic push handle. Hume is not open for the first 100-300ms and hume.push would drop text,
  // so pre-open pushes (e.g. the loop's filler) are buffered and drained once open() resolves.
  let started = false;
  const startStreaming = (): void => {
    if (started) return;
    started = true;
    logger.info('Cloud TTS streaming started', {
      agentId: session.agentId, messageId, voice: settings.cloudVoice,
    });
    sendJson(session.ws, { type: 'voice:tts_start', agentId: session.agentId, messageId });
    sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: 'speaking' });
  };

  let humeOpened = false;
  const preOpenBuffer: string[] = [];
  // Read when the first words arrive: the voice may still be connecting when their turn ends.
  let turn: TurnStamp | undefined;
  const noteTurn = (): TurnStamp => turn ??= turnStamp(session.agentId);
  if (initialContent) noteTurn();
  session.activeBurstPush = (text: string) => {
    noteTurn();
    // Also fires startStreaming so the dashboard shows 'speaking' when a filler plays.
    if (!humeOpened) {
      preOpenBuffer.push(text);
      return;
    }
    try {
      say(text);
      startStreaming();
    } catch { /* burst already closing */ }
  };

  // Text pushed to Hume whose audio Hume has not finished; a failure re-drives it through the local voice.
  // Each push is flushed, and Hume reports the text of each snippet it finishes. A snippet that does not
  // match the front of the pending text leaves it in place, so a sentence is re-said rather than skipped.
  let unspoken = '';
  const say = (text: string): void => { unspoken += `${unspoken ? ' ' : ''}${text}`; hume.push(text); hume.flush(); };
  const sendSpeech = speechSender(session, messageId, 'cloud', noteTurn);
  hume.onWav = (wav) => {
    if (abort.signal.aborted) return;
    sendSpeech(wav);
  };
  hume.onSnippetDone = (text) => {
    const t = text.trim();
    const i = unspoken.indexOf(t);
    if (t && i >= 0 && unspoken.slice(0, i).trim() === '') unspoken = unspoken.slice(i + t.length).trimStart();
  };
  let toolsInFlight = 0;
  let bubbleDoneSeen = false;
  let finishing = false;
  const brackets = createBracketHold();
  // The setup after open is synchronous; a failure inside it waits until every pushed text and buffered
  // event is accounted for, then takes the normal path below.
  const setup: { done: boolean; error: Error | null } = { done: false, error: null };

  // A cloud failure hands the rest of the reply to the local voice, same session: the text Hume has not
  // finished, then the live chunks the local burst hears from here on. Nothing left to say and the reply
  // finished: just release the client.
  hume.onError = (err) => {
    if (abort.signal.aborted) return;
    if (!setup.done) { setup.error = err; return; }
    abort.abort();
    unsubscribe();
    // The running bubble's raw text: an incomplete cue, or a word, URL or control mark split across chunks.
    const held = cueExtractor.held() + sanitizer.takeRaw() + brackets.rest();
    if (!unspoken && !held && finishing) {
      logger.warn('Cloud TTS failed after the reply was spoken', { error: err.message }, session.agentId);
      releaseVoiceClient(session, messageId);
      retireBurst(session, abort);
      return;
    }
    logger.warn('Cloud TTS failed mid-reply, continuing in the local voice', { error: err.message }, session.agentId);
    const chunk = (content: string, done: boolean): WsEvent =>
      ({ type: 'chat:chunk', agentId: session.agentId, messageId: session.activeTts?.bubble ?? '', content, done });
    // The unspoken words go as a bubble of their own, so the running bubble's cue is still looked for. The
    // tools in flight go along, or the local burst's quiet timer would close it under them.
    const replay: WsEvent[] = [
      ...(unspoken ? [chunk(`${unspoken} `, true)] : []),
      ...Array.from({ length: toolsInFlight }, () => ({ type: 'chat:tool_call', agentId: session.agentId }) as WsEvent),
      chunk(held, bubbleDoneSeen),
      ...(finishing ? [{ type: 'agent:status', agentId: session.agentId, status: 'idle' } as WsEvent] : []),
    ];
    // Retired first: the local burst's start would tell the page to drop the words already sent.
    retireBurst(session, abort);
    startTtsForAgent(session, undefined, { forceLocal: true, replayEvents: replay, turn });
  };
  hume.onDrop = hume.onError;

  // Subscribe to chat:chunk synchronously: the proactive watcher unsubscribes when it triggers this
  // burst, so events during the hume.open() handshake would otherwise have no listener.
  const pendingEvents = [...replayEvents];
  let handler: ((event: WsEvent) => void) | null = null;
  const unsubscribe = onSpokenEvent(session, (event: WsEvent) => {
    if (event.type === 'chat:chunk' && event.agentId === session.agentId && event.content) noteTurn();
    if (handler) handler(event);
    else pendingEvents.push(event);
  });
  session.unsubscribeChunk = unsubscribe;

  void (async () => {
    try {
      await hume.open();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      unsubscribe();
      retireBurst(session, abort);
      // Barge-in or session close already tore this burst down; do not re-drive an abandoned turn.
      if (abort.signal.aborted || !sessions.has(session.ws)) {
        logger.info('Cloud TTS open failed after abort/close, not re-driving', { error: msg }, session.agentId);
        return;
      }
      // A transient open failure on a correctly configured cloud voice: re-drive THIS burst through
      // local, replaying the buffered events, and tell the user once. The saved engine is untouched so
      // the next turn retries cloud.
      logger.warn('Cloud TTS open failed, falling back to local voice for this burst', { error: msg }, session.agentId);
      const buffered = pendingEvents.splice(0);
      startTtsForAgent(session, initialContent, { forceLocal: true, replayEvents: buffered, turn });
      return;
    }

    // Cut while connecting (voice closed, a newer prompt, the sleep phrase): nothing of it goes on.
    if (abort.signal.aborted) {
      unsubscribe();
      void hume.close();
      return;
    }

    // Hume is open: drain pushes buffered during the handshake; later pushes go straight to hume.push.
    humeOpened = true;
    const hadBuffered = preOpenBuffer.length > 0;
    for (const buffered of preOpenBuffer) {
      try { say(buffered); } catch { /* ignore */ }
    }
    preOpenBuffer.length = 0;
    // Drained pre-open content needs startStreaming so the dashboard leaves 'thinking'.
    if (hadBuffered) startStreaming();
    let bubbleCount = 0;
    let bubbleChars = 0;
    const QUIET_CLOSE_MS = 4000;
    let quietTimer: ReturnType<typeof setTimeout> | null = null;

    const cancelQuietTimer = (): void => {
      if (quietTimer) { clearTimeout(quietTimer); quietTimer = null; }
    };
    const finishStream = (reason: string): void => {
      if (finishing) return;
      finishing = true;
      cancelQuietTimer();
      logger.info('Cloud TTS: finishing burst', { agentId: session.agentId, messageId, reason });
      const tail = sanitizer.flushUnsafe();
      if (tail) {
        say(tail);
        startStreaming();
      }
      void hume.close().finally(() => {
        // A failure or barge-in already handed the session on; this burst must not touch what replaced it.
        if (abort.signal.aborted) return;
        releaseVoiceClient(session, messageId);
        retireBurst(session, abort);
      });
    };
    const armQuietTimer = (): void => {
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(() => {
        if (abort.signal.aborted) return;
        finishStream('quiet_timeout');
      }, QUIET_CLOSE_MS);
    };
    const maybeArmQuietTimer = (): void => {
      if (bubbleDoneSeen && toolsInFlight === 0) armQuietTimer();
    };
    abort.signal.addEventListener('abort', () => {
      cancelQuietTimer();
      void hume.close();
    }, { once: true });

    // A ((deliver: ...)) cue overrides Hume's description for this turn; without one the baseline
    // description (voice.cloud_voice_description) stays, even if blank.
    const speakText = (text: string): void => {
      const stripped = stripEngineControlMarkers(text);
      if (stripped.length === 0) return;
      const { content, description } = cueExtractor.consume(stripped);
      if (description) hume.setDescription(description);
      if (content.length === 0) return;
      // Whole-sentence buffering: Octave wants complete thoughts, so sanitizer.push releases text only up
      // to the last sentence boundary; bubble-done drains the tail with flushUnsafe.
      const safe = sanitizer.push(content);
      if (safe.length > 0) {
        say(safe);
        startStreaming();
      }
    };
    const pushContent = (raw: string): void => speakText(brackets.take(raw));

    const handleEvent = (event: WsEvent): void => {
      if (abort.signal.aborted || finishing) return;
      if (event.type === 'chat:chunk') {
        if (event.agentId !== session.agentId) return;
        cancelQuietTimer();
        if (session.activeTts) session.activeTts.bubble = event.messageId;
        if (event.content) {
          bubbleChars += event.content.length;
          bubbleDoneSeen = false;
          pushContent(event.content);
        }
        if (event.done) {
          bubbleCount++;
          // Stamp voice-delivered on done: the row is persisted by then.
          markAssistantMessageVoiced(session.agentId, event.messageId);
          // Flush held-back bracket text so it is not dropped at stream end.
          speakText(brackets.rest());
          // Release an unclosed cue as speech, before the sanitizer flush.
          const cueTail = cueExtractor.flush();
          if (cueTail.description) hume.setDescription(cueTail.description);
          if (cueTail.content.length > 0) {
            const safe = sanitizer.push(cueTail.content);
            if (safe.length > 0) {
              say(safe);
              startStreaming();
            }
          }
          const tail = sanitizer.flushUnsafe();
          if (tail) {
            say(tail);
            startStreaming();
          }
          logger.debug('Cloud TTS bubble done', { agentId: session.agentId, bubble: bubbleCount, textChars: bubbleChars });
          bubbleChars = 0;
          bubbleDoneSeen = true;
          maybeArmQuietTimer();
        }
        return;
      }
      if (event.type === 'chat:tool_call') {
        if (event.agentId !== session.agentId) return;
        toolsInFlight++;
        cancelQuietTimer();
        return;
      }
      if (event.type === 'chat:tool_result') {
        if (event.agentId !== session.agentId) return;
        toolsInFlight = Math.max(0, toolsInFlight - 1);
        maybeArmQuietTimer();
        return;
      }
      if (event.type === 'agent:status') {
        if (event.agentId !== session.agentId) return;
        if (event.status === 'idle') finishStream('agent_idle');
        return;
      }
      if (event.type === 'chat:error') {
        if (event.agentId !== session.agentId) return;
        finishStream('chat_error');
        return;
      }
    };

    // Process the proactive watcher's initial chunk, then the events buffered during hume.open(), then
    // attach the live handler.
    if (initialContent) {
      bubbleChars += initialContent.length;
      pushContent(initialContent);
    }
    while (pendingEvents.length > 0) {
      const e = pendingEvents.shift();
      if (e) handleEvent(e);
    }
    handler = handleEvent;
    setup.done = true;
    if (setup.error) hume.onError?.(setup.error);
  })();
}

// Start a TTS burst for a spoken turn that arrives with no burst running. Unsubscribes itself when it
// triggers one, so the burst's own listener does not double-process the event; the burst teardown
// re-subscribes it.
function subscribeProactiveWatcher(session: VoiceSession): () => void {
  const unsubscribe = onSpokenEvent(session, (event: WsEvent) => {
    if (event.type !== 'chat:chunk') return;
    if (event.agentId !== session.agentId) return;
    if (!event.content) return;        // ignore done-only / empty events
    if (session.activeTts) return;     // burst in flight; its listener handles it
    unsubscribe();   // the burst's start clears the session's watcher
    logger.info('Voice TTS: starting burst for a spoken turn', {
      agentId: session.agentId, chars: event.content.length,
    });
    startTtsForAgent(session, event.content);
    const tts = (session as VoiceSession).activeTts;   // the burst just started speaks this bubble
    if (tts) tts.bubble = event.messageId;
  });
  return unsubscribe;
}

// Cuts the burst in flight (if any) and hands the session back to the proactive watcher.
function stopSpeaking(session: VoiceSession): void {
  if (session.activeTts) {
    session.activeTts.abort.abort();
    sendJson(session.ws, { type: 'voice:tts_end', agentId: session.agentId, messageId: session.activeTts.messageId, interrupted: true });
    session.activeTts = null;
    session.activeBurstPush = null;
  }
  if (session.splitter) {
    try { session.splitter.close(); } catch { /* ignore */ }
    session.splitter = null;
  }
  if (session.unsubscribeChunk) {
    session.unsubscribeChunk();
    session.unsubscribeChunk = null;
  }
  // Re-arm the proactive watcher: a barge-in before streaming started tears the burst down without the
  // completion path that normally re-subscribes it. Guarded on null so it cannot double-subscribe.
  if (sessions.has(session.ws) && !session.unsubscribeProactive) {
    session.unsubscribeProactive = subscribeProactiveWatcher(session);
  }
}

/** The owner's Stop: nothing more of this agent is spoken, sound already sent to the page included. */
export function cutSpeech(agentId: string): void {
  for (const s of sessions.values()) {
    if (s.agentId !== agentId) continue;
    if (!s.activeTts) sendJson(s.ws, { type: 'voice:tts_end', agentId, interrupted: true });
    stopSpeaking(s);
  }
}

function bargeIn(session: VoiceSession): void {
  logger.info('Voice barge-in', { agentId: session.agentId });
  stopSpeaking(session);
  // Also cancel the in-flight model call, or the agent keeps generating a reply the user is overriding.
  // preemptAgentForUrgentMessage aborts cleanly; stopAgent would inject a stop marker, wrong for a
  // redirect.
  void import('../agent/runtime.js').then((m) => {
    try { m.preemptAgentForUrgentMessage(session.agentId); } catch { /* ignore */ }
  });
  sendJson(session.ws, { type: 'voice:state', agentId: session.agentId, state: 'listening' });
}
