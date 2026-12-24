// A short "On it." pushed while the agent works is spoken when it is pushed, not when more text arrives.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { askedOfPhonon, setUpVoice } from './helpers/stand-in-voice.js';

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../model-manager.js', async (orig) => (await import('./helpers/stand-in-voice.js')).modelManagerMock(await orig()));
vi.mock('node:child_process', async (orig) => (await import('./helpers/stand-in-voice.js')).childProcessMock(await orig()));
vi.mock('../stt-service.js', async () => (await import('./helpers/voice-world.js')).sttMock());
vi.mock('../smart-turn.js', async () => (await import('./helpers/voice-world.js')).smartTurnMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/voice-world.js')).wsMock());
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getJwtSecret: () => 'secret' }));
vi.mock('../../db/connection.js', async () => (await import('./helpers/voice-world.js')).dbMock());
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: () => ({}), recordedId: () => '', recordHeld: () => ({}) }));

import { runMigrations } from '../../db/migrations.js';
import { endTurnContext } from '../../agent/turn-context.js';
import { isPhononLoaded, stopPhonon } from '../tts-service.js';
import { closeVoiceSession, pushVoiceFiller } from '../voice-ws.js';
import { emit, spokenTurn, ws } from './helpers/voice-world.js';

beforeEach(async () => { setUpVoice(); await spokenTurn(runMigrations); });
afterEach(async () => {
  closeVoiceSession(ws as never);
  endTurnContext('agent-1');
  stopPhonon();
  await vi.waitFor(() => expect(isPhononLoaded()).toBe(false));
});

describe('a filler is spoken at once', () => {
  it('in the dashboard', async () => {
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: 'Let me see.', done: false });
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: '', done: true });
    expect(pushVoiceFiller('agent-1', 'On it.')).toBe(true);
    await vi.waitFor(() => expect(askedOfPhonon().map((a) => a.text)).toEqual(['Let me see.', 'On it.']), 2000);
  });
});
