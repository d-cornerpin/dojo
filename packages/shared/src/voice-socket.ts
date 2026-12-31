/** The voice socket (`/api/ws/voice`), apart from the dashboard's: its text frames. Sound travels as binary frames. */

/** `passive`: the microphone is on, and words are dropped until the wake phrase. */
export type VoiceSocketState = 'idle' | 'listening' | 'capturing' | 'transcribing' | 'waiting' | 'speaking' | 'error' | 'passive';

/** The Dojo to the browser. */
export type VoiceServerFrame =
  | { type: 'voice:opened'; agentId: string; voice: string; speed: number; sttModel: string; wakeWordEnabled: boolean; passive: boolean }
  | { type: 'voice:config_ack'; passive: boolean }
  | { type: 'voice:ping'; ts: number }
  | { type: 'voice:state'; agentId: string; state: VoiceSocketState }
  | { type: 'voice:stt_partial'; agentId: string; text: string }
  | { type: 'voice:stt_final'; agentId: string; text: string; durationMs: number }
  | { type: 'voice:notice'; agentId: string; message: string }
  /** `remainder` is what was said after the wake phrase in the same breath. */
  | { type: 'voice:wake_detected'; agentId: string; phrase: string; remainder: string | null }
  | { type: 'voice:sleep_detected'; agentId: string; phrase: string }
  | { type: 'voice:prompt_submitted'; agentId: string; replyTo?: string }
  | { type: 'voice:tts_start'; agentId: string; messageId: string }
  | { type: 'voice:tts_end'; agentId: string; messageId?: string; interrupted?: boolean };

/** The browser to the Dojo. */
export type VoiceClientFrame =
  | { type: 'config'; pcmSampleRate: number }
  | { type: 'utterance_start' | 'utterance_canonical' | 'utterance_cancel' | 'barge_in' | 'close' }
  | { type: 'utterance_end'; replyTo?: string };
