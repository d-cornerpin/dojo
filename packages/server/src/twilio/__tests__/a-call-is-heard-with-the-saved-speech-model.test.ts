// A phone call is transcribed with the speech model saved in Settings, Voice.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

const transcribeBuffer = vi.hoisted(() => vi.fn(async () => ({ text: '' })));
vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());
vi.mock('../../gateway/ws.js', async () => (await import('../../services/__tests__/mail-world.js')).wsModule());
vi.mock('../../agent/runtime.js', async () => (await import('../../services/__tests__/mail-world.js')).runtimeModule());
vi.mock('../../voice/stt-service.js', async (orig) => ({ ...(await orig<typeof import('../../voice/stt-service.js')>()), transcribeBuffer, ensureSttReady: async () => {} }));

import '../../db/migrations.js';

const { CallSession } = await import('../call-session.js');

beforeEach(async () => { await w.freshWorld(); });

describe('speech on a phone call', () => {
  it('goes to the saved speech model', async () => {
    w.world.db!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('voice.stt_model', 'base.en')").run();
    const s = new CallSession({ callSid: 'CA-stt', streamSid: 'MZ1', direction: 'inbound', fromNumber: '+13035550101', toNumber: '+18085550100', send: () => {} });
    await (s as unknown as { handleUtterance(p: Float32Array): Promise<void> }).handleUtterance(new Float32Array(16000));
    s.end('test');
    expect(transcribeBuffer).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ modelKey: 'base.en' }));
  });
});
