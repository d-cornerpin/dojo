// What the local voice is asked to say, one request for each piece: whole sentences and whole lines, in the
// dashboard and on a call. Only the first sentence of a reply, when it runs long, is begun at a comma, and a
// sentence with no end in sight is not held for ever.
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
import { StreamingSpeechBuffer } from '../text-sanitize.js';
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

/** The pieces a reply is spoken in when it is written a few characters at a time. */
async function dashboardSpeaks(reply: string): Promise<string[]> {
  for (let i = 0; i < reply.length; i += 4) {
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: reply.slice(i, i + 4), done: false });
  }
  emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: '', done: true });
  emit({ type: 'agent:status', agentId: 'agent-1', status: 'idle' } as never);
  // The end of this reply's own burst: a late copy of an earlier one has no start here.
  await vi.waitFor(() => {
    const id = sent.find((m) => m.type === 'voice:tts_start')?.messageId;
    expect(sent.some((m) => m.type === 'voice:tts_end' && m.messageId === id)).toBe(true);
  }, 8000);
  return askedOfPhonon().map((a) => a.text);
}

describe('speech is cut only where a sentence ends', () => {
  it('a comma or an "and" cuts nothing', async () => {
    const first = 'I went over to the hardware shop on the corner, and it opens at nine.';
    const second = 'You can walk over there this afternoon, or take the bus if it rains.';
    expect(await dashboardSpeaks(`${first} ${second}`)).toEqual([first, second]);
  });

  it('the period of a title, an initial, a number or a web address cuts nothing', async () => {
    const first = 'Please remember that on Monday you see Dr. J. Alder about the 3.5 mg dose at example.com/a.b today.';
    const second = 'Done.';
    const spoken = await dashboardSpeaks(`${first} ${second}`);
    expect(spoken).toHaveLength(2);
    expect(spoken[1]).toBe(second);
  });

  it('an abbreviation before a small letter or a number cuts nothing', async () => {
    const said = await dashboardSpeaks('The U.S. office opens at nine. Acme Inc. has moved to No. 12 on Main St. near the bank. Payment is due on Jan. 5.');
    expect(said).toHaveLength(3);
  });

  it('a number is never lost at a cut', async () => {
    const said = await dashboardSpeaks('The price holds as of Dec. 22. Payment is due then. How many eggs? 12. Enough for two.');
    expect(said.join(' ')).toContain('December 22nd.');
    expect(said.slice(-3)).toEqual(['How many eggs?', '12.', 'Enough for two.']);
  });

  it('a times sign holds nothing back', async () => {
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: '5 * 3 = 15. The area is fifteen square feet. And', done: false });
    await vi.waitFor(() => expect(askedOfPhonon().map((a) => a.text).at(-1)).toBe('The area is fifteen square feet.'), 2000);
  });

  it('each line of a list without full stops is spoken as it ends', async () => {
    expect(await dashboardSpeaks('Still to buy:\n1. Two bags of soil\n2. A new hose\n\n* Seeds for the back bed'))
      .toEqual(['Still to buy:', 'Two bags of soil', 'A new hose', 'Seeds for the back bed']);
  });

  it('a long first sentence is begun at its latest comma, and a later one is not', async () => {
    const opening = 'When the delivery comes on Friday morning, and if nobody is home to sign for it,';
    const rest = 'the driver will leave a card by the door.';
    const later = 'After that you have a week to fetch it from the depot, which is open on weekdays, so there is no hurry.';
    expect(await dashboardSpeaks(`${opening} ${rest} ${later}`)).toEqual([opening, rest, later]);
  });

  it('a sentence that never ends is spoken in parts while it is still being written', () => {
    const words = 'and then another thing on the list '.repeat(20);
    const buffer = new StreamingSpeechBuffer();
    const parts = buffer.pushSentencesRaw(words);
    expect(parts.length).toBeGreaterThanOrEqual(2);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(260);
    expect(parts.join('') + buffer.takeRaw()).toBe(words);
  });
});
