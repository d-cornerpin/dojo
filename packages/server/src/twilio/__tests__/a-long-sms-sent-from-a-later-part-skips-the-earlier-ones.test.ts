// A long answer goes out as several texts. When a later part fails, the reply sender retries the
// whole message from part 1, so the earlier parts reach the person twice. `sendSms` therefore
// accepts a `fromPart` (the first part to send, splitting unchanged so part numbers stay stable)
// and reports the failed part as `nextPart` on its failure result, machine-readable for the retry.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

const recordAtDoorMock = vi.fn();
const recordedIdMock = vi.fn();

vi.mock('../auth.js', () => ({
  getTwilioCreds: () => ({ sid: 'ACfake', token: 'fake' }),
}));
vi.mock('../../agent/v2/outbound.js', () => ({
  recordAtDoor: recordAtDoorMock,
  recordedId: recordedIdMock,
}));

const { sendSms, splitForSms } = await import('../client.js');
const { formatForPlainTextChannel } = await import('../../services/plain-text-format.js');

const TO = '+12025550198';
const FROM = '+12025550119';

let failOnCall = 0; // 1-based POST that answers HTTP 400; 0 = never
let callCount = 0;

const fetchSpy = vi.spyOn(globalThis, 'fetch');

function bodyOfCall(i: number): string {
  const init = fetchSpy.mock.calls[i][1] as RequestInit;
  return new URLSearchParams(String(init.body)).get('Body') ?? '';
}

function words(count: number): string {
  const unit = 'alpha bravo charlie delta echo foxtrot golf hotel india juliett kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu ';
  let s = '';
  while (s.length < count) s += unit;
  return s.slice(0, count).trim();
}

// About 4000 characters: three parts, so "from part 2" and "from part 3" are both meaningful.
function longBody(): string {
  return [words(1300), words(1300), words(1300)].join('\n\n');
}

beforeEach(() => {
  recordAtDoorMock.mockReset();
  recordedIdMock.mockReset();
  failOnCall = 0;
  callCount = 0;
  fetchSpy.mockClear().mockImplementation(async (_url: unknown, init?: RequestInit) => {
    callCount++;
    const params = new URLSearchParams(String(init?.body ?? ''));
    if (callCount === failOnCall) {
      return new Response(JSON.stringify({ message: 'x' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({
      sid: 'SMfake1',
      status: 'delivered',
      to: params.get('To'),
      from: params.get('From'),
      body: params.get('Body'),
      date_created: 'x',
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
});

// One spy for the whole file: `mockRestore` after every test would un-hook
// `globalThis.fetch` for good, and the next test's `mockImplementation` would
// update a detached spy while production code reached the real fetch.
afterAll(() => {
  fetchSpy.mockRestore();
});

describe('sendSms from a later part', () => {
  it('a fromPart skips the earlier parts: only parts 2 and 3 go out, and the send is ok', async () => {
    const body = longBody();
    const expected = splitForSms(formatForPlainTextChannel(body));
    expect(expected.length).toBe(3);
    const res = await sendSms(TO, body, FROM, undefined, 1);
    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(bodyOfCall(0)).toBe(expected[1]);
    expect(bodyOfCall(1)).toBe(expected[2]);
  });

  it('a failure on part 3 of 3 carries nextPart 2 and names part 3 of 3 in the error', async () => {
    const body = longBody();
    failOnCall = 3;
    const res = await sendSms(TO, body, FROM);
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.nextPart).toBe(2);
    expect(res.error).toContain('part 3 of 3');
  });

  it('a retry from part 2 whose first post fails carries nextPart 1', async () => {
    const body = longBody();
    failOnCall = 1;
    const res = await sendSms(TO, body, FROM, undefined, 1);
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.nextPart).toBe(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
