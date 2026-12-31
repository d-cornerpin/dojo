// A phone call is transcribed with the speech model saved in Settings, Voice.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../voice/smart-turn.js', () => ({ warmUpSmartTurn: vi.fn(), TURN_COMPLETE_THRESHOLD: 0.5 }));
const ready = vi.hoisted(() => vi.fn(async (_model: string, _signal: AbortSignal) => {}));
const transcribeBuffer = vi.hoisted(() => vi.fn(async () => ({ text: '' })));
vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('../../services/__tests__/mail-world.js')).runtimeModule());
vi.mock('../../voice/stt-service.js', async (orig) => ({ ...(await orig<typeof import('../../voice/stt-service.js')>()), transcribeBuffer, ensureSttReady: ready }));

import '../../db/migrations.js';

const { CallSession } = await import('../call-session.js');

beforeEach(async () => { await w.freshWorld(); });

describe('speech on a phone call', () => {
  it('goes to the saved speech model', async () => {
    w.world.db!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('voice.stt_model', 'base.en')").run();
    const s = new CallSession({ callSid: 'CA-stt', streamSid: 'MZ1', direction: 'inbound', fromNumber: '+13035550101', toNumber: '+18085550100', send: () => {} });
    s.start();
    await vi.waitFor(() => expect(ready).toHaveBeenCalledWith('base.en', expect.any(AbortSignal)));
    await (s as unknown as { handleUtterance(p: Float32Array): Promise<void> }).handleUtterance(new Float32Array(16000));
    const [, options] = transcribeBuffer.mock.calls[0] as unknown as [Buffer, { session: AbortSignal }];
    expect(options.session).toBe(ready.mock.calls[0][1]);
    expect(options.session.aborted).toBe(false);
    s.end('test');
    s.end('again');
    expect(options.session.aborted).toBe(true);
    expect(transcribeBuffer).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ modelKey: 'base.en' }));
  });
});
