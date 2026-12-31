// Outbound call flow: voice_call places the call via Twilio REST. When the callee answers, Twilio
// POSTs /webhook/voice (Direction=outbound-api) and we answer with TwiML <Connect><Stream>, handing the
// call to the voice-stream WebSocket, which attaches to the placeholder session created here on `start`.
// An opening_message, if given, is queued on that session and spoken first.

import { settingsPath } from '@dojo/shared';
import { createLogger } from '../logger.js';
import { placeCall } from './client.js';
import { openAgentCall } from '../agent/abortable-call.js';
import {
  getDefaultFromNumber,
  getNumber,
  isVoiceEnabled,
} from './auth.js';
import { CallSession, getCallSession, registerCallSession, listActiveCallSessions } from './call-session.js';
import { outsideBase } from '../services/tunnel.js';
import { getTwilioVoiceSafeCallers } from '../services/channel-safe-senders.js';
import { resolveRecipient } from './approved-number.js';
import { recipientKind } from '../services/safe-senders.js';
import { reachablePeople, refuseOutsideGrant } from '../agent/v2/send-recipient.js';
import { resolvePendingDelivery, type DoorVerdict } from '../agent/v2/deliveries.js';
import { outsideOutbound } from '../agent/v2/outbound.js';
import { isFailureWokenTurn, tellAgentAndWake } from '../agent/wake-with-notice.js';
import { redactHandedCredentials } from '../credentials/secret-values.js';
import { recordedWords } from '../inspect/redact.js';

const logger = createLogger('twilio-voice-outbound');

export interface VoiceCallInput {
  to: string;
  opening_message?: string;
  purpose?: string;
  from?: string;
  /** The agent placing it, so the owner's Stop can abort it on its way to Twilio. */
  agentId?: string;
}

export interface VoiceCallResult {
  ok: boolean;
  message: string;
  callSid?: string;
}

export async function executeVoiceCall(input: VoiceCallInput): Promise<VoiceCallResult> {
  if (!isVoiceEnabled()) {
    return { ok: false, message: 'Voice NOT placed - Twilio Voice is not enabled. The owner needs to configure and enable Twilio in Settings → Channels → Twilio.' };
  }
  let to = (input.to ?? '').trim();
  if (!to) return { ok: false, message: 'Voice NOT placed - to (recipient number) is required.' };

  // Only a number the owner approved may be rung, matched exactly; the SAVED number is the one dialled.
  const callers = getTwilioVoiceSafeCallers();
  const approved = resolveRecipient(callers, to);
  if (!approved) {
    const valid = callers.length === 0 ? '(none configured yet)' : reachablePeople(input.agentId, 'voice_call');
    return {
      ok: false,
      message: (
        `Voice NOT placed - recipient "${to}" is not on the Twilio Voice safe-caller allowlist. ` +
        (valid ? `Valid recipients: ${valid}. ` : '') +
        `If you need to call someone new, the owner has to add them in Settings → Channels → Twilio first.`
      ),
    };
  }
  const refused = input.agentId === undefined ? null : refuseOutsideGrant(input.agentId, 'voice', approved);
  if (refused) return { ok: false, message: refused };
  to = approved.address;

  const base = outsideBase();
  if (!base) {
    return { ok: false, message: 'Voice NOT placed - the Cloudflare tunnel is not active. Voice calls require a public webhook URL for Twilio to hand the call to the dojo. Start the tunnel in ' + settingsPath('remoteAccess') + ' first.' };
  }
  const voiceWebhook = `${base}/api/twilio/webhook/voice`;
  const statusWebhook = `${base}/api/twilio/webhook/voice-status`;

  const explicitFrom = (input.from ?? '').trim();
  const from = explicitFrom || getDefaultFromNumber();
  if (!from) {
    return { ok: false, message: 'Voice NOT placed - no Twilio number configured. The owner needs to add a number in Settings → Channels → Twilio.' };
  }
  const ownership = getNumber(from);
  if (!ownership) {
    return { ok: false, message: `Voice NOT placed - "${from}" is not a Twilio number the owner has configured.` };
  }
  if (!ownership.voiceEnabled) {
    return { ok: false, message: `Voice NOT placed - Voice is disabled on ${from}.` };
  }

  const slot = input.agentId === undefined ? null : openAgentCall(input.agentId, 'turn');
  const res = await placeCall(to, from, voiceWebhook, statusWebhook, slot?.signal).finally(() => slot?.release());
  if (!res.ok) {
    logger.warn('Outbound voice call failed', { to: recipientKind(to), from, error: res.error });
    // An aborted request cannot say whether Twilio had already taken the call.
    if (slot?.signal.aborted) return { ok: false, message: 'Voice NOT placed - the owner pressed Stop before Twilio confirmed the call.' };
    return { ok: false, message: `Voice NOT placed - the call could not be placed: ${res.error}` };
  }

  // Placeholder session so the answering WS attaches without dropping events (`send` is rebound then).
  const placeholderSend = (_m: string) => {
    /* no-op until WS attaches */
    void _m;
  };
  const session = new CallSession({
    callSid: res.data.sid,
    streamSid: 'pending',
    direction: 'outbound',
    fromNumber: from,
    toNumber: to,
    send: placeholderSend,
    purpose: input.purpose?.trim() || undefined,
  });
  registerCallSession(session);

  // Queue the opening message only when provided: by default the agent stays silent on outbound until
  // the callee says hello (phone-mode rules, voice_call tool description).
  // They are said inside the call's own send, so the call's one row holds them.
  const opening = input.opening_message?.trim();
  // The text the row and the transcript keep, blanked now while this tool call still holds the short values filled into it.
  const blanked = (text: string) => (input.agentId ? recordedWords(input.agentId, redactHandedCredentials(input.agentId, text, 'filled')) : text);
  const words = opening && blanked(opening);
  const spoken = opening ? session.queueAgentSay(opening, undefined, words).catch(() => false) : Promise.resolve(false);
  // With no opening to say, an answered call's row holds that fact instead, under its own key: never read as words sent.
  const answered = opening ? null : { answered: `The call was answered and held live.${session.purpose ? ` Purpose: ${blanked(session.purpose)}` : ''}` };
  const said = spoken.then((ok) => (ok && words ? { text: words } : answered));
  void outsideOutbound(() => recordAnswer(session, res.deliveryId, said, approved.name, input.agentId));

  logger.info('Outbound voice call placed', { callSid: res.data.sid, to: recipientKind(to), from });
  return { ok: true, callSid: res.data.sid, message: `Voice call placed to ${to} (sid=${res.data.sid}). Connecting…` };
}

/** The placed call's row follows the line: delivered once someone answered, with `said` (the opening words if they were
 *  spoken, or that the call was answered when none were given); failed when nobody did, and then the agent that placed it is told. */
async function recordAnswer(session: CallSession, deliveryId: string | null, said: Promise<DoorVerdict['payload']>, name: string, agentId: string | undefined): Promise<void> {
  const inFailureTurn = agentId !== undefined && isFailureWokenTurn(agentId);
  const endedBecause = await session.connected;
  const payload = await said;
  if (deliveryId) {
    resolvePendingDelivery(deliveryId, endedBecause === null
      ? { outcome: 'delivered', detail: 'call answered', payload }
      : { outcome: 'failed', detail: `call not answered (${endedBecause})` });
  }
  if (endedBecause === null || !agentId) return;
  await tellAgentAndWake({
    agentId, from: 'Phone call', inFailureTurn,
    brief: `your call to ${name} was not answered (${endedBecause}), so nothing you meant to say was heard. Do not say they were told. `
      + 'If it still matters, try later or reach them another way, and tell whoever asked for the call.',
  });
}

export function executeVoiceCallEnd(input: { call_id?: string; reason?: string }): { ok: boolean; message: string } {
  const callSid = (input.call_id ?? '').trim();
  if (!callSid) return { ok: false, message: 'Error: call_id is required.' };
  const session = getCallSession(callSid);
  if (!session) return { ok: false, message: `Error: no active call with sid="${callSid}".` };
  // Soft hangup: defer the disconnect by 6 s so the caller's goodbye lands first; the caller speaking
  // again cancels it. Never hard-cut after the agent's last word.
  session.requestSoftHangup(input.reason ?? 'agent_ended');
  return { ok: true, message: `Call ${callSid} closing: waiting ~6 s for caller goodbye before disconnecting.` };
}

export function executeVoiceCallStatus(input: { call_id?: string }): { ok: boolean; message: string } {
  if (input.call_id?.trim()) {
    const session = getCallSession(input.call_id.trim());
    if (!session) return { ok: true, message: `No active call with sid="${input.call_id}".` };
    return { ok: true, message: `Call ${input.call_id} is ${session.isEnded() ? 'ended' : 'active'} (${session.direction}, from ${session.fromNumber} to ${session.toNumber}).` };
  }
  // No call_id: list all active sessions.
  const active = listActiveCallSessions();
  if (active.length === 0) return { ok: true, message: 'No active calls.' };
  const lines = active.map(a => `- ${a.callSid} (${a.direction}, ${a.fromNumber} → ${a.toNumber})`);
  return { ok: true, message: `Active calls (${active.length}):\n${lines.join('\n')}` };
}
