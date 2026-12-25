// Twilio taking a text is not the text arriving: one it then drops is a final failure with Twilio's reason.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

vi.mock('../auth.js', () => ({ getTwilioCreds: () => ({ sid: 'ACfake', token: 'fake' }) }));
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: vi.fn(), recordedId: vi.fn() }));

const { sendSms } = await import('../client.js');

const answer = (body: object) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
let later = 'undelivered';
const fetchSpy = vi.spyOn(globalThis, 'fetch');

beforeEach(() => {
  vi.useFakeTimers();
  later = 'undelivered';
  fetchSpy.mockClear().mockImplementation(async (_url: unknown, init?: RequestInit) => (init?.method === 'POST'
    ? answer({ sid: 'SM1', status: 'queued' })
    : answer({ sid: 'SM1', status: later, error_code: later === 'undelivered' ? 30006 : null })));
});
afterAll(() => { fetchSpy.mockRestore(); vi.useRealTimers(); });

const send = async () => {
  const sent = sendSms('+12025550198', 'see you at noon', '+12025550119');
  await vi.advanceTimersByTimeAsync(10_000);
  return sent;
};

describe('a text the phone company drops is not sent', () => {
  it('is a final failure that carries the reason', async () => {
    expect(await send()).toMatchObject({ ok: false, final: true, error: expect.stringContaining('30006') });
  });

  it('stands as sent while it is still on its way', async () => {
    later = 'queued';
    expect(await send()).toMatchObject({ ok: true });
  });
});
