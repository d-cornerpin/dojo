// A single underscore never keeps the voice silent while the reply is still being written: italics close at
// their second mark, and a mark with no partner holds nothing past its line.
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
vi.mock('../../agent/access/read.js', () => ({ mayUseChannel: () => true }));

import { runMigrations } from '../../db/migrations.js';
import { endTurnContext } from '../../agent/turn-context.js';
import { isPhononLoaded, stopPhonon } from '../tts-service.js';
import { closeVoiceSession } from '../voice-ws.js';
import { emit, sent, spokenTurn, ws } from './helpers/voice-world.js';

beforeEach(async () => { setUpVoice(); sent.length = 0; await spokenTurn(runMigrations); });
afterEach(async () => {
  closeVoiceSession(ws as never);
  endTurnContext('agent-1');
  stopPhonon();
  await vi.waitFor(() => expect(isPhononLoaded()).toBe(false));
});

/** A reply written a few characters at a time and not yet finished: the pieces asked of the voice so far. */
async function spokenSoFar(reply: string, last: string): Promise<void> {
  for (let i = 0; i < reply.length; i += 4) {
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: reply.slice(i, i + 4), done: false });
  }
  await vi.waitFor(() => expect(askedOfPhonon().map((a) => a.text)).toContain(last), 2000);
}

describe('an underscore does not hold speech back', () => {
  it('a word in underscore italics is spoken with its sentence', async () => {
    await spokenSoFar('That is _important_. Next comes the rest. And', 'Next comes the rest.');
    expect(askedOfPhonon()[0]!.text).toBe('That is important.');
  });

  it('italics that close after the full stop hold nothing back', async () => {
    await spokenSoFar('_Read this first._ Then carry on. And', 'Read this first. Then carry on.');
  });

  it('an underscore with no partner holds nothing past its line', async () => {
    await spokenSoFar('The column is called _id\nIt is never empty. And', 'It is never empty.');
  });
});
