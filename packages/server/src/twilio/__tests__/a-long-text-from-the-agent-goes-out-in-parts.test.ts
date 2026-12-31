// A text the agent sends that is longer than one Twilio body goes out whole, as several texts in order,
// and a failure part way says which of them have already left.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

vi.mock('../auth.js', () => ({
  isSmsEnabled: () => true,
  getDefaultFromNumber: () => '+12025550119',
  getNumber: (n: string) => ({ number: n, smsEnabled: true }),
  getTwilioCreds: () => ({ sid: 'ACfake', token: 'fake' }),
}));
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: vi.fn(), recordedId: vi.fn() }));
vi.mock('../../services/channel-safe-senders.js', () => ({
  getTwilioSmsSafeSenders: () => [{ name: 'Owner', address: '+12025550198' }],
}));
vi.mock('../../services/safe-senders.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ownerIMessageRecords: () => [] }));
vi.mock('../../agent/access/read.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), mayReachOthersOn: () => true }));

const { executeSmsSend } = await import('../sms-outbound.js');

const BODY = Array.from({ length: 450 }, (_, i) => `step${i} turn left`).join('. ');
const posted: string[] = [];
let failOnPost = 0;
const refused = () => new Response(JSON.stringify({ message: 'x' }), { status: 400 });
let failure: () => Response;

const fetchSpy = vi.spyOn(globalThis, 'fetch');
beforeEach(() => {
  posted.length = 0;
  failOnPost = 0;
  failure = refused;
  fetchSpy.mockImplementation(async (_url: unknown, init?: RequestInit) => {
    const body = new URLSearchParams(String(init?.body ?? '')).get('Body') ?? '';
    posted.push(body);
    return posted.length === failOnPost
      ? failure()
      : new Response(JSON.stringify({ sid: `SM${posted.length}`, status: 'delivered', body }), { status: 200 });
  });
});
afterAll(() => { fetchSpy.mockRestore(); });

describe('a long sms_send', () => {
  it('goes out whole, in order, as texts Twilio will take', async () => {
    const res = await executeSmsSend({ to: '+12025550198', body: BODY }, 'agent-1');
    expect(res.ok).toBe(true);
    expect(posted.length).toBeGreaterThan(3);
    expect(posted.every((p) => p.length <= 1600)).toBe(true);
    expect(posted.join(' ').replace(/\s+/g, ' ')).toBe(BODY);
  });

  it.each([
    ['refused', 2, refused, 'sent: part 1)', 'part 2 of'],
    ['left without an answer', 3, () => { throw new Error('fetch failed'); }, 'sent: part 1, 2)', 'the failed part may already have gone'],
    ['dropped by the phone company', 1, () => new Response(JSON.stringify({ sid: 'SM1', status: 'undelivered' }), { status: 200 }), 'sent: part 2, 3', 'part 1 of'],
  ])('says which texts left when one is %s', async (_how, post, answer, sent, failed) => {
    failOnPost = post;
    failure = answer;
    const res = await executeSmsSend({ to: '+12025550198', body: BODY }, 'agent-1');
    expect(res.ok).toBe(false);
    expect(res.message).toContain('only PARTLY sent, do not send the whole message again');
    expect(res.message).toContain(sent);
    expect(res.message).toContain(failed);
  });

  it('says nothing went when the first text is refused', async () => {
    failOnPost = 1;
    const res = await executeSmsSend({ to: '+12025550198', body: BODY }, 'agent-1');
    expect(res.message).toMatch(/^SMS NOT sent/);
  });
});
