// Twilio Voice call session: one instance per active phone call (inbound or outbound), bridging Twilio's
// Media Streams WebSocket to the agent runtime.
//
// Caller μ-law frames are decoded and VAD-gated; each utterance is transcribed and submitted to the primary
// agent as `[SOURCE: PHONE CALL FROM <num>]`; the reply is synthesized, μ-law encoded and sent back as paced
// 20 ms frames. Lifecycle: new CallSession on `start`, frame() per media frame, end() on `stop`.
// A per-call max-duration cap applies (Settings, Voice). Tools are NOT recorded, transcripts only.

import { v4 as uuidv4 } from 'uuid';
import { PLATFORM_SENDER } from '@dojo/shared';
import { resolveOrCreateConversation } from '../memory/conversations.js';
import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { getPrimaryAgentId } from '../config/platform.js';
import { getAgentRuntime } from '../agent/runtime.js';
import { activeRuns, liveCalls } from '../agent/shared-state.js';
import { redactHandedCredentials } from '../credentials/secret-values.js';
import {
  decodeTwilioFrame,
  chunkForTwilio,
  muLawEncode,
  float32ToInt16At8k,
  createBiquadState,
  applyAntiAliasLP,
  type BiquadState,
} from './audio-codec.js';
import { getTwilioConfig } from './auth.js';
import { getTwilioVoiceSafeCallers, senderWakes } from '../services/channel-safe-senders.js';
import { addressesMatch } from '../services/imessage-bridge.js';
import { callUtteranceText } from '../tools/inbound-fences.js';
import { isOwnerIMessageRecipient } from '../services/safe-senders.js';
import { recordInboundMeta } from '../agent/v2/inbound-channel.js';
import { insertInboundMessageIfAbsent } from '../work/ask-title.js';
import { recordAtDoor, recordedId, recordHeld } from '../agent/v2/outbound.js';
import { mayUseChannel } from '../agent/access/read.js';
import { sanitizeForSpeech } from '../voice/text-sanitize.js';
import { isBackchannel, isPhantom, isEchoOf, endsWithQuestion } from '../voice/backchannel.js';
import { loadVoiceSettings, HOLD_RANGES, type VoiceSettings } from '../voice/voice-settings.js';
import { pcmFloatToWav } from '../voice/wav.js';
import { predictTurnComplete, TURN_COMPLETE_THRESHOLD, warmUpSmartTurn } from '../voice/smart-turn.js';

const logger = createLogger('twilio-call-session');

// Simple energy-based VAD constants. Tunable.
const VAD_FRAME_MS = 20;
const VAD_ENERGY_THRESHOLD = 0.01; // RMS in [0,1].
// A sound is speech only once it has lasted this long: an echo burst off a speakerphone is shorter, a spoken "stop" longer.
const MIN_SPEECH_MS = 200;
// ~200 ms of pre-onset context (10 frames) so STT does not get a half-clipped first word.
const LOOKBACK_FRAMES = 10;

const TWILIO_FRAME_INTERVAL_MS = 20;
// Sound the phone holds ahead of what it plays, so a late timer never leaves it empty.
const TTS_LEAD_MS = 200;

export interface CallSessionInit {
  callSid: string;
  streamSid: string;
  direction: 'inbound' | 'outbound';
  fromNumber: string;
  toNumber: string;
  send: (msg: string) => void;  // JSON string sender on the WS
  // The call's purpose, from the outbound voice_call args.
  purpose?: string;
}

interface PendingTtsChunk {
  pcm: Float32Array;
  sampleRate: number;
  text: string;
}

export class CallSession {
  readonly callSid: string;
  readonly streamSid: string;
  readonly direction: 'inbound' | 'outbound';
  readonly fromNumber: string;
  readonly toNumber: string;
  /** The person on the call: on an outbound call `fromNumber` is our own Twilio number. */
  private readonly otherParty: string;
  /** The agent this call is with: whose turns and promises the call holds. */
  readonly agentId: string | null;
  private send: (msg: string) => void;

  private readonly logRowId: string;
  private started = false;
  private ended = false;
  private settleConnected!: (endedBecause: string | null) => void;
  /** Settles once: null when the call is connected, or why it ended before anyone was on the line. */
  readonly connected = new Promise<string | null>((settle) => { this.settleConnected = settle; });
  private startedAt = Date.now();
  private maxDurationTimer: ReturnType<typeof setTimeout> | null = null;
  // Per-call utterance counter: gives each utterance its own external message id (CA123:1, CA123:2, ...),
  // since the unique index on (agent_id, channel, external_message_id) would drop later ones.
  private utteranceSeq = 0;

  private speechBuffer: Float32Array[] = [];
  private speechSamples = 0;
  private hasSpeech = false;
  private silenceMs = 0;
  private speechMs = 0;
  private speechConfirmed = false;
  // The saved voice settings for the utterance being heard; read once at onset, not per frame.
  private voiceSettings: VoiceSettings | null = null;
  // The pause Smart Turn was asked about; replaced when the caller goes on, so a late answer ends no later pause.
  private askedPause: { finished: boolean } | null = null;

  private framesReceived = 0;
  private framesLogged = 0;
  private peakEnergy = 0;

  // Lowpass state for the 8 to 16 kHz upsample; it must persist across frames (no boundary glitches).
  private aaLpState: BiquadState = createBiquadState();

  // Rolling pre-onset ring so the first phoneme is not clipped when VAD onset fires mid-word.
  private lookbackRing: Float32Array[] = [];

  private ttsQueue: PendingTtsChunk[] = [];
  private ttsTimer: ReturnType<typeof setTimeout> | null = null;
  /** The frames of the sentence being sent now. */
  private ttsFrames: Buffer[] = [];
  /** When the phone has played all it was sent, on the performance.now() clock. */
  private playsUntil = 0;
  /** Sentences sent, or being sent, and when the phone has played each to its end. */
  private playing: Array<{ text: string; until: number }> = [];

  // Serial sentence-text queue: streaming TTS feeds one sentence at a time; one drain worker synthesizes
  // in FIFO order and pushes PCM to ttsQueue in submission order, so audio never plays out of order.
  // Each sentence's `heard` settles true once its audio is queued to the caller, false when it is dropped.
  private pendingSpeechTexts: Array<{ text: string; written: string; generation: number; heard: (queued: boolean) => void }> = [];
  private speechSynthRunning = false;
  // Bumped on barge-in: sentences still queued or being synthesized under an older generation are dropped.
  private speechGeneration = 0;
  /** Set by the TTS bridge once the cloud voice has failed on this call; the call then stays local. */
  private voiceState: { cloudDown: boolean; agentId: string };

  // Running transcript stitched at the end into twilio_call_log.transcript.
  // `text` has saved logins blanked; `spoken`, kept in memory only, is what an echo would repeat.
  private transcript: Array<{ at: string; speaker: 'caller' | 'agent'; text: string; spoken?: string }> = [];

  // The call's purpose, set at construct time from the outbound voice_call args.
  purpose: string | null = null;

  // Soft hangup window: voice_call_end sets this timer instead of disconnecting at once, so the closing
  // ritual can finish. Caller speech during the window cancels the hangup.
  private pendingHangupTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingHangupReason: string | null = null;
  // The sound now being heard was heard over the agent's own audio, or cancelled a goodbye hang-up: it is always answered.
  private spokeOver = false;

  constructor(init: CallSessionInit) {
    this.callSid = init.callSid;
    this.streamSid = init.streamSid;
    this.direction = init.direction;
    this.fromNumber = init.fromNumber;
    this.toNumber = init.toNumber;
    this.otherParty = init.direction === 'outbound' ? init.toNumber : init.fromNumber;
    this.send = init.send;
    this.purpose = init.purpose ?? null;
    this.logRowId = uuidv4();
    this.agentId = getPrimaryAgentId();
    this.voiceState = { cloudDown: false, agentId: this.agentId ?? PLATFORM_SENDER };
    this.startedAt = Date.now();
    this.persistInitialLog();
    this.armMaxDuration();
    logger.info('CallSession started', {
      callSid: this.callSid, streamSid: this.streamSid, direction: this.direction, agentId: this.agentId,
    });
  }

  // ── Lifecycle ──────────────────────────────────────────────────

  private persistInitialLog(): void {
    try {
      getDb().prepare(`
        INSERT OR IGNORE INTO twilio_call_log (
          id, call_sid, direction, from_number, to_number, status, handler,
          started_at, agent_id
        ) VALUES (?, ?, ?, ?, ?, 'in-progress', 'agent', datetime('now'), ?)
      `).run(
        this.logRowId,
        this.callSid,
        this.direction,
        this.fromNumber,
        this.toNumber,
        this.agentId,
      );
    } catch (err) {
      logger.warn('CallSession log insert failed', {
        callSid: this.callSid, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private armMaxDuration(): void {
    const cfg = getTwilioConfig();
    const ms = Math.max(60_000, cfg.voiceMaxMinutesPerCall * 60_000);
    this.maxDurationTimer = setTimeout(() => {
      logger.warn('Call hit max duration cap, ending', { callSid: this.callSid });
      // End through the module-level helper so the registry entry is cleared too, then drop the call at
      // Twilio at once: the cap must not wait for a goodbye window.
      endCallSession(this.callSid, 'max_duration_reached');
      void import('./client.js').then((m) => m.endCall(this.callSid)).catch((err) => logger.warn('Twilio hang-up after the time cap failed', { callSid: this.callSid, error: err instanceof Error ? err.message : String(err) }));
    }, ms);
  }

  /** Twilio `start` event - real audio about to flow. */
  start(): void {
    this.started = true;
    this.settleConnected(null);
    // Pump any TTS queued before the WS `start` event bound `send` (the outbound opening_message is
    // queued immediately).
    this.kickTtsPump();

    // Pre-warm Smart Turn and STT (Moonshine's first load takes ~600 ms) so the first utterance does not pay for it.
    // Fire-and-forget; a no-op once loaded.
    void warmUpSmartTurn();
    void (async () => {
      try {
        const { ensureSttReady } = await import('../voice/stt-service.js');
        await ensureSttReady(loadVoiceSettings().sttModel);
      } catch (err) {
        logger.warn('STT pre-warm failed (non-fatal)', {
          callSid: this.callSid, error: err instanceof Error ? err.message : String(err),
        });
      }
    })();

    // Inbound greeting 1.5 s after the WS hands off. The inbound phone-mode prompt relies on it ("You
    // already greeted with Hello there!"). Outbound calls supply their own opening_message instead.
    if (this.direction === 'inbound') {
      setTimeout(() => {
        if (this.ended) return;
        void this.queueAgentSay('Hello there!');
      }, 1500);
    }
  }

  /** Process one inbound μ-law base64 frame: decode, run VAD, hand a finished utterance to the agent. */
  async frame(payloadBase64: string): Promise<void> {
    if (this.ended || !this.started) return;
    // The lowpass strips the spectral images the cheap upsampler creates above ~3.4 kHz; without it
    // Moonshine returns empty text on phone audio.
    const rawDecoded = decodeTwilioFrame(payloadBase64);
    const float = applyAntiAliasLP(rawDecoded, this.aaLpState);

    this.lookbackRing.push(float);
    while (this.lookbackRing.length > LOOKBACK_FRAMES) {
      this.lookbackRing.shift();
    }

    // Buffer only after VAD onset; pre-onset silence stays in the ring and is prepended on the first
    // speech frame, keeping the STT buffer small and dense.
    if (this.hasSpeech) {
      this.speechBuffer.push(float);
      this.speechSamples += float.length;
    }

    const energy = rms(float);
    if (energy > this.peakEnergy) this.peakEnergy = energy;
    this.framesReceived++;
    if (this.framesReceived === 1 || this.framesReceived - this.framesLogged >= 50) {
      logger.info('Twilio frames', {
        callSid: this.callSid,
        framesReceived: this.framesReceived,
        peakEnergy: Number(this.peakEnergy.toFixed(4)),
        currentEnergy: Number(energy.toFixed(4)),
        threshold: VAD_ENERGY_THRESHOLD,
        hasSpeech: this.hasSpeech,
      });
      this.framesLogged = this.framesReceived;
    }

    if (energy > VAD_ENERGY_THRESHOLD) {
      this.silenceMs = 0;
      this.askedPause = null;
      this.speechMs += VAD_FRAME_MS;
      if (!this.hasSpeech) {
        // Onset starts buffering only: whether this sound really speaks, and what it may cut off, waits
        // until it has lasted MIN_SPEECH_MS.
        this.spokeOver = this.isAgentSpeaking();
        this.voiceSettings = loadVoiceSettings();
        // Prepend the lookback ring (it already ends with the current frame) so the first phoneme is not clipped.
        for (const c of this.lookbackRing) {
          this.speechBuffer.push(c);
          this.speechSamples += c.length;
        }
      }
      this.hasSpeech = true;
      // Only confirmed speech cuts the agent off, and only when Voice interruption is on; a shorter sound
      // started nothing. Bumping the generation also drops any sentence already queued or mid-synthesis
      // under the old one, so a stale sentence never plays after the caller spoke.
      if (!this.speechConfirmed && this.voiceSettings && this.speechMs >= MIN_SPEECH_MS) {
        this.speechConfirmed = true;
        logger.info('VAD: speech started', { callSid: this.callSid, energy: Number(energy.toFixed(4)) });
        const overAgent = this.isAgentSpeaking();
        if (overAgent) {
          this.spokeOver = true;
          if (this.voiceSettings.bargeIn) {
            const drained = this.ttsQueue.length;
            const droppedFrames = this.ttsFrames.length;
            const droppedTexts = this.pendingSpeechTexts.length;
            this.dropUnplayed('the caller spoke over it');
            // Empties the sound the phone already holds, so the voice stops at once.
            this.send(JSON.stringify({ event: 'clear', streamSid: this.streamSid }));
            this.dropQueuedSpeech();
            this.speechGeneration += 1;
            if (this.ttsTimer) {
              clearTimeout(this.ttsTimer);
              this.ttsTimer = null;
            }
            logger.info('Barge-in: yielded TTS to caller', {
              callSid: this.callSid,
              droppedChunks: drained,
              droppedFrames,
              droppedPendingTexts: droppedTexts,
              newGeneration: this.speechGeneration,
            });
          }
        }
        // Soft hangup pending (agent said goodbye): caller speech means they are not done, so cancel it.
        if (this.pendingHangupTimer) {
          this.spokeOver = true;
          clearTimeout(this.pendingHangupTimer);
          this.pendingHangupTimer = null;
          logger.info('Soft hangup cancelled: caller resumed speaking', {
            callSid: this.callSid, originalReason: this.pendingHangupReason,
          });
        }
      }
    } else {
      if (this.hasSpeech) this.silenceMs += VAD_FRAME_MS;
    }

    // The turn ends after the pause the saved patience gives: quick 600 ms, patient 1500 ms; after the quick pause
    // Smart Turn is asked once, and a finished sentence ends the turn then. A sound not yet confirmed as speech is
    // dropped after only MIN_SPEECH_MS of quiet, so separate short sounds never add up.
    if (!this.hasSpeech || !this.voiceSettings) return;
    const pauseMs = this.speechConfirmed ? 300 + HOLD_RANGES[this.voiceSettings.turnPatience].min : MIN_SPEECH_MS;
    if (this.silenceMs >= pauseMs || this.askedPause?.finished) {
      const buf = this.heardSoFar();
      this.speechBuffer = [];
      this.speechSamples = 0;
      this.askedPause = null;
      const spokeOver = this.spokeOver; this.spokeOver = false;
      const speechMsCaptured = this.speechMs;
      this.silenceMs = 0;
      this.hasSpeech = false;
      this.speechMs = 0;
      this.speechConfirmed = false;
      this.voiceSettings = null;
      if (speechMsCaptured < MIN_SPEECH_MS) {
        // Never confirmed as speech: it started nothing, so there is no text and nothing to resume.
        logger.debug('VAD: dropped short sound', { callSid: this.callSid, speechMs: speechMsCaptured });
        return;
      }
      logger.info('VAD: utterance complete, flushing to STT', {
        callSid: this.callSid,
        sampleCount: buf.length,
        speechMs: speechMsCaptured,
      });
      await this.handleUtterance(buf, spokeOver);
    } else if (this.speechConfirmed && !this.askedPause && this.silenceMs >= 300 + HOLD_RANGES.quick.min) {
      const pause = { finished: false };
      this.askedPause = pause;
      void predictTurnComplete(this.heardSoFar(), 16000).then((p) => { pause.finished = p !== null && p >= TURN_COMPLETE_THRESHOLD; });
    }
  }

  private heardSoFar(): Float32Array {
    const out = new Float32Array(this.speechSamples);
    let offset = 0;
    for (const chunk of this.speechBuffer) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  // Words a speakerphone echo could repeat: agent lines queued since the caller last spoke; "(not heard" lines were never played.
  private agentLinesSinceCallerSpoke(): string[] {
    const since = this.transcript.map((e) => e.speaker).lastIndexOf('caller') + 1;
    return this.transcript.slice(since).filter((e) => !e.text.startsWith('(not heard')).map((e) => e.spoken ?? e.text);
  }

  private async handleUtterance(pcm16k: Float32Array, spokeOver = false): Promise<void> {
    let text = '';
    const t0 = Date.now();
    try {
      const wav = pcmFloatToWav(pcm16k, 16000);
      // Caller audio is never written to disk: only the transcript is kept.
      const { transcribeBuffer } = await import('../voice/stt-service.js');
      const r = await transcribeBuffer(wav, { mime: 'audio/wav', modelKey: loadVoiceSettings().sttModel });
      text = r.text.trim();
      logger.info('STT result', {
        callSid: this.callSid,
        sampleCount: pcm16k.length,
        durationMs: Date.now() - t0,
        textLength: text.length,
      });
    } catch (err) {
      logger.warn('Inbound utterance STT failed', {
        callSid: this.callSid, error: err instanceof Error ? err.message : String(err),
      });
      void this.queueAgentSay('Sorry, I did not catch that.');
      return;
    }
    if (!text) { this.resumeCancelledHangup(); return; }
    // The call may have ended while this was being transcribed: those words wake nothing.
    if (this.ended) return;
    // Only words heard over the agent's own audio can be its voice back from the speaker, cut off or not.
    const dropWhy = isPhantom(text) ? 'phantom' : spokeOver && isEchoOf(text, this.agentLinesSinceCallerSpoke()) ? 'echo' : null;
    if (dropWhy) {
      logger.debug('Call utterance dropped', { callSid: this.callSid, reason: dropWhy });
      this.resumeCancelledHangup();
      return;
    }
    this.transcript.push({ at: new Date().toISOString(), speaker: 'caller', text });
    logger.debug('Caller utterance', { callSid: this.callSid, text: text.slice(0, 200) });
    // A pending goodbye hang-up (its timer running again or cancelled by a sound) is decided by these words: a
    // bare acknowledgement re-arms it, anything else keeps the call open.
    if (this.pendingHangupReason) {
      if (isBackchannel(text)) { this.resumeCancelledHangup(); return; }
      if (this.pendingHangupTimer) clearTimeout(this.pendingHangupTimer);
      this.pendingHangupTimer = null;
      this.pendingHangupReason = null;
      logger.info('Soft hangup cancelled by the caller\'s words', { callSid: this.callSid });
    }
    // A bare "ok" said while the agent was silent is not a request, unless the agent had just asked something.
    const lastSaid = [...this.transcript].reverse().find((t) => t.speaker === 'agent' && !t.text.startsWith('(not heard'))?.text ?? '';
    if (!spokeOver && isBackchannel(text) && !endsWithQuestion(lastSaid)) return;

    // Submit to the agent runtime as a user-role message.
    const primaryId = this.agentId ?? getPrimaryAgentId();
    if (!primaryId) {
      logger.warn('No primary agent, dropping utterance', { callSid: this.callSid });
      return;
    }
    const otherPartyName = resolveTwilioCallerName(this.otherParty);
    const otherPartyDisplay = otherPartyName ?? this.otherParty;
    const sourceTag = `[SOURCE: PHONE CALL FROM ${otherPartyDisplay}]`;
    // The trailer's `To:` is for engine diagnostics: the leg's technical destination, which is
    // the opposite side from the badge.
    const trailerToNumber =
      this.direction === 'outbound' ? this.fromNumber : this.toNumber;
    // Phone-mode context lines, parsed by the prompt assembler (inbound or outbound, their name, the purpose);
    // hidden from the user bubble in non-wordy mode along with the SID/To trailer.
    const callbackNumber = this.direction === 'outbound' ? this.fromNumber : this.toNumber;
    const trailer =
      `Call SID: ${this.callSid}\n` +
      `To: ${trailerToNumber}\n` +
      `Direction: ${this.direction}\n` +
      `Their Name: ${otherPartyName ?? ''}\n` +
      `Purpose: ${this.purpose ?? ''}\n` +
      `Callback: ${callbackNumber}`;
    const content = `${sourceTag}\n\n${callUtteranceText(this.otherParty, otherPartyDisplay, text)}\n\n${trailer}`;
    const msgId = uuidv4();
    try {
      const conversationId = resolveOrCreateConversation(primaryId, {
        channel: 'phone', provider: 'twilio', counterpartyId: this.otherParty, threadRoot: null,
      });
      // Structured routing metadata, stamped before handleMessage runs so the turn reads it. A live call is
      // already connected, so the reply is always spoken back (authorized: no safe-sender gate).
      const inboundMetaObj = {
        channel: 'phone' as const,
        accountKind: 'agent' as const,
        authorized: true,
        sender: this.otherParty,
        phoneCallSid: this.callSid,
        phoneFromNumber: this.otherParty,
        recipientAddress: this.otherParty,
        relation: isOwnerIMessageRecipient(this.otherParty) ? 'owner' as const
          : senderWakes('phone', null, this.otherParty) ? 'known_contact' as const : 'third_party' as const,
      };
      // Channel, sender and the auth verdict are stamped in the write from the meta this leg already
      // holds, never re-derived. recordInboundMeta below records the full blob; the external message
      // id (call sid plus utterance number) de-duplicates repeat inserts.
      insertInboundMessageIfAbsent({
        id: msgId,
        agentId: primaryId,
        role: 'user',
        content,
        conversationId,
        externalMessageId: `${this.callSid}:${++this.utteranceSeq}`,
        channel: inboundMetaObj.channel,
        senderId: inboundMetaObj.sender,
        authorized: inboundMetaObj.authorized,
      });
      recordInboundMeta(msgId, inboundMetaObj);
      broadcast({
        type: 'chat:message',
        agentId: primaryId,
        message: {
          id: msgId, agentId: primaryId, role: 'user' as const,
          content,
          // Carry the same inbound_meta and conversationId the DB row holds, so attribution
          // is identical live and on refetch.
          conversationId,
          inboundMeta: JSON.stringify(inboundMetaObj),
          tokenCount: null, modelId: null, cost: null, latencyMs: null,
          createdAt: new Date().toISOString(),
        },
      });
      const runtime = getAgentRuntime();
      void runtime.handleMessage(primaryId, content).catch(err => {
        logger.error('runtime.handleMessage failed on call utterance', {
          callSid: this.callSid, error: err instanceof Error ? err.message : String(err),
        });
      });
    } catch (err) {
      logger.error('Failed to persist call utterance', {
        callSid: this.callSid, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ── Outbound TTS ───────────────────────────────────────────────

  /** Drop the sentences still waiting to be spoken; each of their promises settles as not queued. */
  dropQueuedSpeech(): void {
    for (const item of this.pendingSpeechTexts) item.heard(false);
    this.pendingSpeechTexts = [];
  }

  /**
   * Speak text to the caller, cleaned for speech: sentences are synthesized in order, stitched into 20 ms
   * μ-law frames and paced out over the Media Streams WebSocket. Resolves once the audio is queued to the
   * caller, or dropped; only words queued on a connected call are recorded as said, and only for them is it true.
   * Parts of one streamed answer pass the generation of their first, so a barge-in hushes words still being written.
   * `words` are the ones to write down when the caller of this method has already blanked them.
   */
  async queueAgentSay(text: string, generation = this.speechGeneration, words = text): Promise<boolean> {
    if (this.ended) return false;
    const trimmed = sanitizeForSpeech(text).trim();
    if (!trimmed) return false;
    // The voice channel grant is checked here, the one door all speech into a live call passes
    // (auto-route arms, engine ack, streaming sentences, pre-tool filler). A null agent is the
    // platform speaking, not an agent reaching a human, so a grant has no opinion on it.
    if (this.agentId && !mayUseChannel(this.agentId, 'voice')) {
      recordedId(recordHeld({
        agentId: this.agentId, tool: 'speech-out', channel: 'phone',
        recipientId: this.otherParty,
      }, 'withheld: this agent holds no voice channel grant'), 'twilio: call speech-out withheld', { callSid: this.callSid });
      logger.warn('Phone speech-out withheld: the speaking agent holds no voice channel grant', {
        callSid: this.callSid, agentId: this.agentId,
      });
      return false;
    }
    const written = sanitizeForSpeech(this.agentId ? redactHandedCredentials(this.agentId, words) : words).trim();
    logger.debug('Agent says', { callSid: this.callSid, text: written.slice(0, 200) });
    // Enqueue with the generation these words belong to and kick the single-flight drain worker, which
    // synthesizes in FIFO order and skips sentences from before a barge-in.
    const queued = await new Promise<boolean>((heard) => {
      this.pendingSpeechTexts.push({ text: trimmed, written, generation, heard });
      void this.drainSpeechTexts();
    });
    if (!queued || (await this.connected) !== null) return false;
    this.transcript.push({ at: new Date().toISOString(), speaker: 'agent', text: written, spoken: trimmed });
    // Speech-out record: inside an outbound scope the sentences of one reply fold into one row (one thing
    // the caller heard); outside a scope (the call's own opener) each stands as its own row.
    recordedId(recordAtDoor({
      outcome: 'delivered', channel: 'phone', tool: 'speech-out',
      agentId: this.agentId ?? undefined, recipientId: this.otherParty,
      detail: `call ${this.callSid}`,
    }), 'twilio: call speech-out', { callSid: this.callSid });
    return true;
  }

  /**
   * Single-flight drain over `pendingSpeechTexts`: synthesizes one sentence at a time, pushing PCM in order.
   * Sentences from before the latest barge-in are dropped. A failing cloud voice is covered inside the
   * bridge (local voice); a sentence no engine can speak is skipped.
   */
  private async drainSpeechTexts(): Promise<void> {
    if (this.speechSynthRunning) return;
    this.speechSynthRunning = true;
    try {
      while (this.pendingSpeechTexts.length > 0 && !this.ended) {
        const item = this.pendingSpeechTexts.shift()!;
        if (item.generation < this.speechGeneration) {
          logger.info('TTS skipped (stale generation, post-barge-in)', {
            callSid: this.callSid, itemGeneration: item.generation, current: this.speechGeneration,
          });
          item.heard(false);
          continue;
        }
        let queued = false;
        try {
          const { synthesizeForTwilio } = await import('./tts-bridge.js');
          const pcm = await synthesizeForTwilio(item.text, this.voiceState);
          if (!pcm) {
            // No engine could speak it: skip the sentence.
            logger.warn('TTS produced no audio for sentence (skipped)', { callSid: this.callSid });
          } else if (item.generation < this.speechGeneration || this.ended) {
            // The caller spoke or hung up during synthesis, so the audio is dropped.
            logger.info('TTS dropped post-synth (stale generation)', { callSid: this.callSid });
          } else {
            this.ttsQueue.push({ ...pcm, text: item.written });
            queued = true;
            if (this.started) this.kickTtsPump();
          }
        } catch (err) {
          logger.warn('TTS for call utterance failed (skipped)', {
            callSid: this.callSid, error: err instanceof Error ? err.message : String(err),
          });
        }
        item.heard(queued);
      }
    } finally {
      this.speechSynthRunning = false;
    }
  }

  /** Send the first frame on the current tick instead of waiting one frame interval for the timer. */
  private kickTtsPump(): void {
    if (this.ttsTimer) return;
    this.pumpTts();
  }

  /** Send every frame that is due by the clock, up to the lead; after a silence the clock starts again from now. */
  private pumpTts(): void {
    this.ttsTimer = null;
    if (this.ended) return;
    const now = performance.now();
    this.playsUntil = Math.max(this.playsUntil, now);
    while (this.playsUntil - now < TTS_LEAD_MS) {
      const frame = this.ttsFrames.shift();
      if (!frame) {
        const chunk = this.ttsQueue.shift();
        if (!chunk) return;
        this.ttsFrames = chunkForTwilio(muLawEncode(float32ToInt16At8k(chunk.pcm, chunk.sampleRate)));
        this.playing = [...this.playing.filter((p) => p.until > now), { text: chunk.text, until: Infinity }];
        continue;
      }
      this.send(JSON.stringify({
        event: 'media',
        streamSid: this.streamSid,
        media: { payload: frame.toString('base64') },
      }));
      this.playsUntil += TWILIO_FRAME_INTERVAL_MS;
      if (this.ttsFrames.length === 0) this.playing.at(-1)!.until = this.playsUntil;
    }
    this.ttsTimer = setTimeout(() => this.pumpTts(), TWILIO_FRAME_INTERVAL_MS);
  }

  // ── End handling ───────────────────────────────────────────────

  end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    liveCalls.delete(this.callSid);
    this.settleConnected(reason);
    // Re-arm the one owed clock, dynamically to avoid a cycle; a failure here only means the promise waits for the next arm.
    void import('../agent/v2/owed.js').then((m) => m.armOwedClock()).catch(() => {});
    if (this.maxDurationTimer) {
      clearTimeout(this.maxDurationTimer);
      this.maxDurationTimer = null;
    }
    if (this.ttsTimer) {
      clearTimeout(this.ttsTimer);
      this.ttsTimer = null;
    }
    this.dropQueuedSpeech();
    this.dropUnplayed(!this.started ? 'the call was not answered' : reason === 'max_duration_reached' ? 'the call reached its time limit'
      : ['twilio_stop', 'ws_closed', 'completed', 'failed', 'no-answer', 'busy', 'canceled'].includes(reason) ? 'the caller hung up' : 'the call was ended after the goodbye');
    const durationSeconds = Math.round((Date.now() - this.startedAt) / 1000);
    const transcriptText = this.transcript.length === 0
      ? null
      : this.transcript.map(t => `[${t.at}] ${t.speaker}: ${t.text}`).join('\n');
    const endStatus = (reason === 'failed' || reason === 'no-answer' || reason === 'busy' || reason === 'canceled') ? reason : 'completed';
    try {
      getDb().prepare(`
        UPDATE twilio_call_log
        SET status = ?,
            ended_at = datetime('now'),
            duration_seconds = ?,
            transcript = ?,
            ended_reason = ?
        WHERE id = ?
      `).run(endStatus, durationSeconds, transcriptText, reason, this.logRowId);
    } catch (err) {
      logger.warn('CallSession final log update failed', {
        callSid: this.callSid, error: err instanceof Error ? err.message : String(err),
      });
    }
    logger.info('CallSession ended', {
      callSid: this.callSid, reason, durationSeconds, transcriptLines: this.transcript.length,
    });
  }

  /** Drop audio queued to the caller but not yet played; it was recorded as said, so one line names it. */
  private dropUnplayed(why: string): void {
    const now = performance.now();
    const unheard = [...this.playing.filter((p) => p.until > now), ...this.ttsQueue].map((c) => c.text);
    if (unheard.length > 0) this.transcript.push({ at: new Date().toISOString(), speaker: 'agent', text: `(not heard, ${why}: ${unheard.join(' ')})` });
    this.ttsQueue = [];
    this.ttsFrames = [];
    this.playing = [];
    this.playsUntil = 0;
  }

  /** Talking now: playing, queued, or being shaped by the voice. */
  private isAgentSpeaking(): boolean {
    return this.ttsQueue.length > 0 || this.ttsFrames.length > 0 || performance.now() < this.playsUntil || this.pendingSpeechTexts.length > 0 || this.speechSynthRunning;
  }

  isEnded(): boolean { return this.ended; }

  /** The speech generation an answer stamps its parts with; only a barge-in moves it. */
  getSpeechGeneration(): number { return this.speechGeneration; }

  /** A goodbye hang-up a sound cancelled, when that sound said nothing to the agent, is scheduled again. */
  private resumeCancelledHangup(): void {
    if (this.pendingHangupReason && !this.pendingHangupTimer) this.requestSoftHangup(this.pendingHangupReason);
  }

  isStarted(): boolean { return this.started; }

  /**
   * Schedule the disconnect after a delay instead of ending at once when `voice_call_end` fires, so the
   * closing ritual can finish. Caller speech cancels it (VAD onset); calling again resets the timer.
   * The window starts again while the agent is speaking, and once more for a turn still writing its words.
   */
  requestSoftHangup(reason: string, delayMs = 6000, waitedForTurn = false): void {
    if (this.ended) return;
    if (this.pendingHangupTimer) {
      clearTimeout(this.pendingHangupTimer);
    }
    this.pendingHangupReason = reason;
    logger.info('Soft hangup scheduled', { callSid: this.callSid, reason, delayMs });
    this.pendingHangupTimer = setTimeout(() => {
      this.pendingHangupTimer = null;
      const r = this.pendingHangupReason ?? reason;
      this.pendingHangupReason = null;
      if (this.ended) return;
      // Words queued on a call nobody answered are never played, so they hold nothing.
      const speaking = this.started && this.isAgentSpeaking();
      if (speaking || (!waitedForTurn && activeRuns.has(this.agentId ?? ''))) {
        this.requestSoftHangup(r, delayMs, waitedForTurn || !speaking);
        return;
      }
      logger.info('Soft hangup window elapsed; disconnecting', { callSid: this.callSid, reason: r });
      // End via the module-level helper so the registry entry is cleared too, then hang up the line at Twilio.
      endCallSession(this.callSid, r);
      void import('./client.js').then((m) => m.endCall(this.callSid)).catch((err) => logger.warn('Twilio hang-up after the goodbye failed', { callSid: this.callSid, error: err instanceof Error ? err.message : String(err) }));
    }, delayMs);
  }

  /**
   * Rebind the WS send-back: voice-stream.ts connects an outbound call's placeholder session (no-op
   * sender) to the real WebSocket on `start`.
   */
  bindSend(send: (msg: string) => void, streamSid: string): void {
    this.send = send;
    (this as { streamSid: string }).streamSid = streamSid;
  }
}

// ── Helpers ──────────────────────────────────────────────────────

function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** Friendly name from the Twilio voice safe-callers list, or null when not listed or the lookup fails. */
export function resolveTwilioCallerName(fromNumber: string): string | null {
  if (!fromNumber || fromNumber === '(unknown)') return null;
  try {
    const list = getTwilioVoiceSafeCallers();
    const hit = list.find(s => addressesMatch(s.address, fromNumber));
    return hit?.name?.trim() || null;
  } catch {
    return null;
  }
}

// ── Per-process session registry (call_sid → session) ─────────────

const sessionsByCallSid = new Map<string, CallSession>();

export function registerCallSession(s: CallSession): void {
  sessionsByCallSid.set(s.callSid, s);
  liveCalls.add(s.callSid);
}

export function getCallSession(callSid: string): CallSession | null {
  return sessionsByCallSid.get(callSid) ?? null;
}

// Calls the signed voice webhook answered with a stream, keyed by call id: the audio socket is public, so
// only these may open an inbound session, and their numbers are the webhook's verified ones.
const ANNOUNCED_CALL_TTL_MS = 60_000;
const announcedCalls = new Map<string, { from: string; to: string }>();

export function announceCall(callSid: string, from: string, to: string): void {
  announcedCalls.set(callSid, { from, to });
  setTimeout(() => announcedCalls.delete(callSid), ANNOUNCED_CALL_TTL_MS).unref();
}

/** The announced numbers for a call, usable once and only within the time limit; null otherwise. */
export function takeAnnouncedCall(callSid: string): { from: string; to: string } | null {
  const announced = announcedCalls.get(callSid) ?? null;
  announcedCalls.delete(callSid);
  return announced;
}

export function endCallSession(callSid: string, reason: string): void {
  const s = sessionsByCallSid.get(callSid);
  if (s) s.end(reason);
  sessionsByCallSid.delete(callSid);
}

/** Is a call with this agent live? */
export const agentOnCall = (agentId: string): boolean => [...sessionsByCallSid.values()].some((s) => s.agentId === agentId && !s.isEnded());

export function listActiveCallSessions(): Array<{ callSid: string; direction: string; fromNumber: string; toNumber: string; agentId: string | null }> {
  return [...sessionsByCallSid.values()].filter(s => !s.isEnded()).map(s => ({
    callSid: s.callSid,
    direction: s.direction,
    fromNumber: s.fromNumber,
    toNumber: s.toNumber,
    agentId: s.agentId,
  }));
}
