// A login the agent says on a call is spoken, and blanked in the call's transcript.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

const synthesize = vi.fn(async (_text: string) => ({ pcm: new Float32Array(160), sampleRate: 8000 }));
vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('../../services/__tests__/mail-world.js')).runtimeModule());
vi.mock('../../voice/smart-turn.js', () => ({ predictTurnComplete: async () => null, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {} }));
vi.mock('../../voice/stt-service.js', () => ({ ensureSttReady: async () => {}, DEFAULT_STT_MODEL_KEY: 'moonshine-base' }));
vi.mock('../tts-bridge.js', () => ({ synthesizeForTwilio: (text: string) => synthesize(text) }));

import '../../db/migrations.js';

const { CallSession } = await import('../call-session.js');
const { noteFilledValues, noteHandedCredentialValues } = await import('../../credentials/secret-values.js');

beforeEach(async () => { await w.freshWorld(); });

describe('a secret said on a call', () => {
  it('is not in the transcript, whether it is a filled PIN or a saved password', async () => {
    const s = new CallSession({ callSid: 'CA-pin', streamSid: 'MZ1', direction: 'outbound', fromNumber: '+18085550100', toNumber: '+13035550101', send: () => {} });
    s.start();
    // The opening arrives already blanked by the tool call that holds the short value.
    const release = noteFilledValues(s.agentId!, ['4821']);
    await s.queueAgentSay('The PIN is 4821.', undefined, 'The PIN is <redacted-credential>.');
    release();
    noteHandedCredentialValues(s.agentId!, ['hunter2horse']);
    await s.queueAgentSay('The password is hunter2horse.');
    s.end('test');
    expect(synthesize.mock.calls.map(c => c[0]).join(' ')).toContain('hunter2horse');
    const { transcript } = w.world.db!.prepare("SELECT transcript FROM twilio_call_log WHERE call_sid = 'CA-pin'").get() as { transcript: string };
    expect(transcript).not.toMatch(/4821|hunter2horse/);
    expect(transcript).toContain('The password is <redacted-credential>.');
  });
});
