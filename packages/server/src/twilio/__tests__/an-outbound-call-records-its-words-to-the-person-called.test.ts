// On a call the agent placed, what it says is recorded as said to the person called, not to the Dojo's own number.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('../../services/__tests__/mail-world.js')).runtimeModule());
vi.mock('../../voice/smart-turn.js', () => ({ predictTurnComplete: async () => null, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {} }));
vi.mock('../../voice/stt-service.js', () => ({ ensureSttReady: async () => {}, DEFAULT_STT_MODEL_KEY: 'moonshine-base' }));
vi.mock('../tts-bridge.js', () => ({ synthesizeForTwilio: async () => ({ pcm: new Float32Array(160), sampleRate: 8000 }) }));

import '../../db/migrations.js';

const { CallSession } = await import('../call-session.js');

beforeEach(async () => { await w.freshWorld(); });

describe('words said on an outbound call', () => {
  it('are recorded to the person called', async () => {
    const s = new CallSession({ callSid: 'CA-out', streamSid: 'MZ1', direction: 'outbound', fromNumber: '+18085550100', toNumber: '+13035550101', send: () => {} });
    s.start();
    expect(await s.queueAgentSay('Your table is booked.')).toBe(true);
    s.end('test');
    const rows = w.world.db!.prepare("SELECT recipient_id FROM deliveries WHERE tool = 'speech-out'").all();
    expect(rows).toEqual([{ recipient_id: '+13035550101' }]);
  });
});
