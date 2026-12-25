// A reply that ends in an emoji: only its sentence is asked of the local voice, and the Mac's own voice is asked
// nothing, on a call and in the dashboard.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { askedOfPhonon, saidByMac, setUpVoice } from './helpers/stand-in-voice.js';

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../model-manager.js', async (orig) => (await import('./helpers/stand-in-voice.js')).modelManagerMock(await orig()));
vi.mock('node:child_process', async (orig) => (await import('./helpers/stand-in-voice.js')).childProcessMock(await orig()));
vi.mock('../stt-service.js', async () => (await import('./helpers/voice-world.js')).sttMock());
vi.mock('../smart-turn.js', async () => (await import('./helpers/voice-world.js')).smartTurnMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/voice-world.js')).wsMock());
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getJwtSecret: () => 'secret' }));
vi.mock('../../db/connection.js', async () => (await import('./helpers/voice-world.js')).dbMock());
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: () => ({}), recordedId: () => '', recordHeld: () => ({}) }));
vi.mock('../../agent/access/read.js', () => ({ mayUseChannel: () => true }));

import { runMigrations } from '../../db/migrations.js';
import { endTurnContext } from '../../agent/turn-context.js';
import { CallSession } from '../../twilio/call-session.js';
import { StreamingSpeechBuffer } from '../text-sanitize.js';
import { isPhononLoaded, stopPhonon } from '../tts-service.js';
import { closeVoiceSession } from '../voice-ws.js';
import { emit, sent, spokenTurn, ws } from './helpers/voice-world.js';

const SENTENCE = 'I have finished tidying up the whole folder for you!';

beforeEach(async () => { setUpVoice(); sent.length = 0; await spokenTurn(runMigrations); });
afterEach(async () => {
  closeVoiceSession(ws as never);
  endTurnContext('agent-1');
  stopPhonon();
  await vi.waitFor(() => expect(isPhononLoaded()).toBe(false));
});

describe('an emoji alone is never spoken', () => {
  it('on a call', async () => {
    const call = new CallSession({ callSid: 'CA1', streamSid: 'MZ1', direction: 'outbound', fromNumber: '+12025550119', toNumber: '+12025550121', send: () => {} });
    call.start();
    const buffer = new StreamingSpeechBuffer();
    for (const part of [...buffer.pushSentencesRaw(`${SENTENCE} 🎉`), buffer.takeRaw()]) await call.queueAgentSay(part);
    call.end('completed');
    expect(askedOfPhonon().map((a) => a.text)).toEqual([SENTENCE]);
    expect(saidByMac()).toEqual([]);
  });

  it('in the dashboard', async () => {
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: `${SENTENCE} 🎉`, done: true });
    emit({ type: 'agent:status', agentId: 'agent-1', status: 'idle' } as never);
    await vi.waitFor(() => expect(sent.some((m) => m.type === 'voice:tts_end')).toBe(true), 8000);
    expect(askedOfPhonon().map((a) => a.text)).toEqual([SENTENCE]);
    expect(saidByMac()).toEqual([]);
  });
});
