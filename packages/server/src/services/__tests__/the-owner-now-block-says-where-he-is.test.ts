// The owner's calendar is read in the background and stored, so a turn's context never waits on the network for it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

const live = vi.hoisted(() => ({
  bridge: false, readable: true as boolean | null, tunnel: { status: 'inactive', url: null as string | null },
  twilio: { configured: false, enabled: false, smsEnabled: false, voiceEnabled: false, accountSid: null, voiceMaxMinutesPerCall: 30, voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: '', numbers: [] as Array<{ number: string; label: string | null; isDefault: boolean; smsEnabled: boolean; voiceEnabled: boolean }> },
}));
vi.mock('../imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
vi.mock('../imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => live.readable }));
vi.mock('../tunnel.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTunnelStatus: () => ({ enabled: true, mode: 'quick', status: live.tunnel.status, url: live.tunnel.url, error: null, startedAt: null, cloudflaredInstalled: true }), outsideBase: () => (live.tunnel.status === 'active' && live.tunnel.url ? live.tunnel.url : null) }));
vi.mock('../../twilio/auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getTwilioConfig: () => live.twilio }));

const cal = vi.hoisted(() => ({ items: [] as unknown[], sources: [] as unknown[], failures: [] as unknown[] }));
vi.mock('../../tools/unified-read.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), calendarItems: async () => ({ items: cal.items, calendars: [], failures: cal.failures, sources: cal.sources, emptySurfaces: [] }) }));

const wishes = vi.hoisted(() => ({ hits: [] as unknown[], hang: false, calls: 0 }));
vi.mock('../../vault/store.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), semanticSearch: async () => { wishes.calls++; return wishes.hang ? new Promise(() => {}) : wishes.hits; } }));
const embeds = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../../memory/embeddings.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), generateEmbedding: async () => { embeds.calls++; return new Float32Array([1, 0]); } }));

import { runMigrations } from '../../db/migrations.js';
import { ownerNow, refreshOwnerSnapshot, saidAboutBeingTold } from '../owner-now.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { insertMessage } from '../../memory/message-store.js';

interface Snapshot {
  readAt: number;
  connected: boolean;
  failed: boolean;
  until?: number;
  items: Array<{ key: string; title: string; startISO: string; endISO?: string; allDay: boolean }>;
}

/** The stored snapshot, parsed; undefined while nothing has been stored. */
function snapshot(): Snapshot | undefined {
  const row = mockDb.current!.prepare(`SELECT value FROM config WHERE key = 'owner_calendar'`).get() as { value: string } | undefined;
  return row ? JSON.parse(row.value) as Snapshot : undefined;
}

const REVIEW = { title: 'Quarterly review', startISO: '2026-12-10T16:00:00.000Z', endISO: '2026-12-10T17:00:00.000Z', allDay: false, when: '', sources: [] };

const setConfig = (key: string, value: string): void => {
  mockDb.current!.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  // The main agent the block is read for, and the owner name its sentences are built from.
  mockDb.current.prepare(`INSERT INTO agents (id, name) VALUES ('primary', 'Agent')`).run();
  setConfig('primary_agent_id', 'primary');
  setConfig('owner_name', 'Owner');
  clearPlatformConfigCache();
  live.bridge = false;
  live.readable = true;
  live.tunnel = { status: 'inactive', url: null };
  live.twilio = { configured: false, enabled: false, smsEnabled: false, voiceEnabled: false, accountSid: null, voiceMaxMinutesPerCall: 30, voiceUnknownCallerAction: 'reject', voiceVoicemailGreeting: '', numbers: [] };
  cal.items = [];
  cal.sources = [];
  cal.failures = [];
  wishes.hits = [];
  wishes.hang = false;
  wishes.calls = 0;
  embeds.calls = 0;
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('refreshOwnerSnapshot', () => {
  it('one event on a connected calendar is stored with its dedup key and its end', async () => {
    cal.sources = [{}];
    cal.items = [REVIEW];
    await refreshOwnerSnapshot();
    const s = snapshot();
    expect(s?.connected).toBe(true);
    expect(s?.failed).toBe(false);
    expect(s?.items).toEqual([{
      key: 'quarterly review|2026-12-10T16:00:00.000Z',
      title: 'Quarterly review',
      startISO: '2026-12-10T16:00:00.000Z',
      endISO: '2026-12-10T17:00:00.000Z',
      allDay: false,
    }]);
  });

  it('the stored read says how far ahead it reaches: seven days after it was read', async () => {
    cal.sources = [{}];
    cal.items = [REVIEW];
    await refreshOwnerSnapshot();
    const s = snapshot();
    expect(s?.until).toBe(s!.readAt + 7 * 86_400_000);
  });

  it('an account that could not be read marks the snapshot failed, so a missing event is not a cancellation', async () => {
    cal.sources = [{}];
    cal.items = [REVIEW];
    cal.failures = [{ label: 'work calendar', error: 'token expired' }];
    await refreshOwnerSnapshot();
    const s = snapshot();
    expect(s?.connected).toBe(true);
    expect(s?.failed).toBe(true);
  });

  it('a read that failed and brought no event keeps the last good picture', async () => {
    cal.sources = [{}];
    cal.items = [REVIEW];
    await refreshOwnerSnapshot();
    cal.items = [];
    cal.failures = [{ label: 'work calendar', error: 'network down' }];
    await refreshOwnerSnapshot();
    expect(snapshot()?.items.map((i) => i.title)).toEqual(['Quarterly review']);
    expect(snapshot()?.failed).toBe(false);
  });

  it('no connected calendar stores a snapshot that says so, with no events', async () => {
    cal.sources = [];
    await refreshOwnerSnapshot();
    const s = snapshot();
    expect(s?.connected).toBe(false);
    expect(s?.items).toEqual([]);
  });

  it('it writes only the calendar row and nothing else', async () => {
    const keysBefore = new Set((mockDb.current!.prepare('SELECT key FROM config').all() as Array<{ key: string }>).map((r) => r.key));
    cal.sources = [{}];
    cal.items = [REVIEW];
    await refreshOwnerSnapshot();
    const added = (mockDb.current!.prepare('SELECT key FROM config').all() as Array<{ key: string }>)
      .map((r) => r.key).filter((k) => !keysBefore.has(k));
    expect(added).toEqual(['owner_calendar']);
  });

  it('the reaper runs the read every half hour, started and not awaited', async () => {
    // Read here, not imported at the top: the reaper drags the whole product graph in around this file's
    // iMessage mocks, and the capability registry would then bind the real bridge instead of the mock, which
    // takes the owner's iMessage door away from every other case in this file.
    const { REAPER_KINDS } = await import('../../work/work-reaper.js');
    const kind = REAPER_KINDS.find((k) => k.id === 'owner-calendar');
    expect(kind?.everyMs).toBe(1_800_000);
    expect(kind?.kicked).toBe(true);
  });
});

describe('ownerNow', () => {
  const MIN = 60_000;
  const NOW = Date.parse('2026-12-10T16:20:00.000Z');

  const OWNER = { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' };
  const COORDINATOR = { address: '+15550001111', name: 'Coordinator', is_primary: false, sharing_level: 'cautious' };
  const CONTACT = { kind: 'person', isOwner: false, senderId: '+15550001111', inboundChannel: 'imessage', name: 'Coordinator' };

  /** The calendar as the background read stores it, `over` rewriting what a case cares about. */
  const storeCalendar = (over: Partial<Snapshot> = {}): void => {
    setConfig('owner_calendar', JSON.stringify({
      readAt: NOW - 5 * MIN, connected: true, failed: false,
      items: [{ key: `quarterly review|${REVIEW.startISO}`, title: REVIEW.title, startISO: REVIEW.startISO, endISO: REVIEW.endISO, allDay: REVIEW.allDay }],
      ...over,
    }));
  };

  /** A message the owner wrote, with its time set by hand. */
  const ownerRow = (words: string, atMs: number): void => {
    const id = insertMessage({
      agentId: 'primary', role: 'user', content: words, channel: 'imessage', senderId: '+15550009999', authorized: true,
      inboundMeta: JSON.stringify({ channel: 'imessage', authorized: true, sender: '+15550009999', relation: 'owner' }),
    }).id;
    mockDb.current!.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(atMs, id);
  };

  const imessageList = (...contacts: unknown[]): void => {
    setConfig('imessage_approved_senders', JSON.stringify([OWNER, ...contacts]));
    live.bridge = true;
  };

  /** Out, the switch on, the owner on iMessage, his calendar read five minutes ago, and one message from him. */
  const theBox = (): void => {
    setConfig('initiative', 'on');
    setConfig('user_presence', 'away');
    imessageList();
    storeCalendar();
    ownerRow('in a review, back at noon', NOW - 40 * MIN);
  };

  const calendarLine = (text: string): string => text.split('\n').find((l) => l.startsWith('Calendar')) ?? '';
  /** The lines under the doors header: the door list, and after it whatever the doors as a whole say. */
  const afterDoors = (text: string): string[] => {
    const lines = text.split('\n');
    return lines.slice(lines.findIndex((l) => l.startsWith('Doors that exist')) + 1);
  };
  const onDoor = (text: string, start: string): boolean =>
    afterDoors(text).some((l) => l.startsWith(start));

  /** What only the owner's own block may say: his calendar by title, his own words, and what he said about being told. */
  const saysEverything = (text: string): void => {
    expect(text).toContain('Out: not looking at the dashboard.');
    expect(text).toContain('Acting on your own: on.');
    expect(calendarLine(text)).toContain('Calendar now: Quarterly review until');
    expect(text).toContain('in a review, back at noon');
    expect(text).toContain('- I am busy until 4 today');
    expect(onDoor(text, '- iMessage text: imessage_send to +15550009999')).toBe(true);
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T16:20:00Z'));
  });
  afterEach(() => { vi.useRealTimers(); });

  it('an Out owner gets where he is, the switch, his calendar, his last words, and his doors', () => {
    theBox();
    saysEverything(ownerNow(['I am busy until 4 today']));
  });

  it('a calendar read three hours ago says nothing about now', () => {
    theBox();
    storeCalendar({ readAt: NOW - 180 * MIN });
    const text = ownerNow(['I am busy until 4 today']);
    expect(calendarLine(text)).toBe('Calendar: not read.');
    expect(text).not.toContain('Quarterly review');
  });

  it('a calendar an account could not be read on says so on its line, and a whole read says nothing of it', () => {
    theBox();
    storeCalendar({ failed: true });
    const failed = calendarLine(ownerNow([]));
    expect(failed).toContain('Calendar now: Quarterly review until');
    expect(failed.endsWith('one calendar could not be read).')).toBe(true);

    storeCalendar({ failed: false });
    const whole = ownerNow([]);
    expect(calendarLine(whole)).toContain('Calendar now: Quarterly review until');
    expect(whole).not.toContain('could not be read');
  });

  it('an all-day entry is named by its day, never a clock time, and one covering today is on the line', () => {
    theBox();
    const allDay = (title: string, from: string, to: string) => ({ key: title, title, startISO: `${from}T00:00:00.000Z`, endISO: `${to}T00:00:00.000Z`, allDay: true });
    storeCalendar({ items: [allDay('Holiday', '2026-12-10', '2026-12-11'), allDay('Offsite', '2026-12-25', '2026-12-26')] });
    expect(calendarLine(ownerNow([]))).toBe('Calendar now: all day: Holiday; next: all day: Offsite on 2026-12-25 (read 5 min ago).');
    imessageList(COORDINATOR);
    const ctx = openTurnContext('primary');
    ctx.address = CONTACT as never;
    try {
      expect(calendarLine(ownerNow([]))).toBe('Calendar now: an all-day entry; next: an all-day entry on 2026-12-25 (read 5 min ago).');
    } finally {
      endTurnContext('primary');
    }
  });

  it('nothing said about being told leaves that section out', () => {
    theBox();
    expect(ownerNow([])).not.toContain('Said about being told');
  });

  it("a Be Cautious contact's turn gets when and where only: no title, no quoted words, no stated preference", () => {
    theBox();
    imessageList(COORDINATOR);
    const ctx = openTurnContext('primary');
    ctx.address = CONTACT as never;
    try {
      const text = ownerNow(['I am busy until 4 today']);
      expect(calendarLine(text)).toContain('Calendar now: busy until');
      expect(text).not.toContain('Quarterly review');
      expect(text).toContain('Last wrote');
      expect(text).not.toContain('in a review, back at noon');
      expect(text).not.toContain('I am busy until 4');
      expect(text).toContain('Out: not looking at the dashboard.');
      expect(text).toContain('Acting on your own: on.');
      expect(onDoor(text, '- iMessage text: imessage_send to +15550009999')).toBe(true);
    } finally {
      endTurnContext('primary');
    }
  });

  it('the same contact saved as Open Book gets the whole block', () => {
    theBox();
    imessageList({ ...COORDINATOR, sharing_level: 'open_book' });
    const ctx = openTurnContext('primary');
    ctx.address = CONTACT as never;
    try {
      saysEverything(ownerNow(['I am busy until 4 today']));
    } finally {
      endTurnContext('primary');
    }
  });

  it('with the switch off the block says whose switch it is and still names the doors that exist', () => {
    theBox();
    setConfig('initiative', 'off');
    const text = ownerNow(['I am busy until 4 today']);
    expect(text).toContain("Acting on your own: off (the owner's switch). Your promises bring you back only when someone writes, so promise people an answer once Owner has replied, not a time.");
    expect(text).not.toContain('Acting on your own: on.');
    expect(afterDoors(text)).toEqual([
      '- Dashboard: write it as your reply; carries anything. Owner is Out and not looking at it.',
      '- iMessage text: imessage_send to +15550009999; carries text and files.',
    ]);
  });

  it('a box that reaches him nowhere away from the Dojo says that last', () => {
    expect(afterDoors(ownerNow([]))).toEqual([
      '- Dashboard: write it as your reply; carries anything.',
      'Nothing reaches Owner away from the Dojo on this box.',
    ]);
  });
});

describe('saidAboutBeingTold', () => {
  const NOW = Date.parse('2026-12-10T16:20:00.000Z');
  const DAY = 86_400_000;

  const OPEN = { address: '+15550001111', name: 'Coordinator', is_primary: false, sharing_level: 'open_book' };
  const CAUTIOUS = { ...OPEN, sharing_level: 'cautious' };
  const CONTACT = { kind: 'person', isOwner: false, senderId: '+15550001111', inboundChannel: 'imessage', name: 'Coordinator' };
  const OWNER_TURN = { kind: 'person', isOwner: true, name: 'Owner' };

  /** A remembered wish, its age set by hand. */
  const hit = (id: string, content: string, source: string, daysAgo: number): unknown => ({
    id, content, source, similarity: 0.9,
    createdAt: new Date(NOW - daysAgo * DAY).toISOString(),
  });

  /** One read of the wishes on an open-book contact's turn against the primary agent. */
  const fromOpenContact = async (): Promise<string[]> => {
    setConfig('imessage_approved_senders', JSON.stringify([OPEN]));
    const ctx = openTurnContext('primary');
    ctx.address = CONTACT as never;
    try {
      return await saidAboutBeingTold('primary');
    } finally {
      endTurnContext('primary');
    }
  };

  afterEach(() => { vi.useRealTimers(); });

  it('what he said this week comes before what he said long ago, newest first', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
    wishes.hits = [
      hit('h-old', 'Text me only about storms', 'agent', 30),
      hit('h-new', 'I am busy until 4 today', 'agent', 1),
    ];
    expect(await fromOpenContact()).toEqual(['I am busy until 4 today', 'Text me only about storms']);
  });

  it('a line the owner himself wrote says so, the way the recall lane says it', async () => {
    wishes.hits = [hit('h1', 'Text me only after 6', 'owner', 1)];
    expect(await fromOpenContact()).toEqual(['(from the owner) Text me only after 6']);
  });

  it('the question is embedded once, not once per turn', async () => {
    wishes.hits = [hit('h1', 'I am busy until 4 today', 'agent', 1)];
    await fromOpenContact();
    const afterFirst = embeds.calls;
    await fromOpenContact();
    expect(embeds.calls).toBe(afterFirst);
  });

  it('a different embedding model rebuilds the question vector once', async () => {
    wishes.hits = [hit('h1', 'I am busy until 4 today', 'agent', 1)];
    await fromOpenContact();
    const afterFirst = embeds.calls;
    setConfig('embedding_config', '{"provider":"ollama","model":"other-embed-text"}');
    await fromOpenContact();
    expect(embeds.calls).toBe(afterFirst + 1);
  });

  it('a search still running when the deadline passes returns nothing at once', async () => {
    wishes.hang = true;
    vi.useFakeTimers();
    setConfig('imessage_approved_senders', JSON.stringify([OPEN]));
    const ctx = openTurnContext('primary');
    ctx.address = CONTACT as never;
    try {
      const pending = saidAboutBeingTold('primary');
      await vi.advanceTimersByTimeAsync(300);
      expect(await pending).toEqual([]);
    } finally {
      endTurnContext('primary');
    }
  });

  it("the owner's own turn reads nothing: he wrote the words himself", async () => {
    wishes.hits = [hit('h1', 'Text me only after 6', 'owner', 1)];
    const ctx = openTurnContext('primary');
    ctx.address = OWNER_TURN as never;
    try {
      expect(await saidAboutBeingTold('primary')).toEqual([]);
    } finally {
      endTurnContext('primary');
    }
    expect(wishes.calls).toBe(0);
  });

  it('a Be Cautious contact reads nothing at all', async () => {
    wishes.hits = [hit('h1', 'Text me only after 6', 'owner', 1)];
    setConfig('imessage_approved_senders', JSON.stringify([CAUTIOUS]));
    const ctx = openTurnContext('primary');
    ctx.address = CONTACT as never;
    try {
      expect(await saidAboutBeingTold('primary')).toEqual([]);
    } finally {
      endTurnContext('primary');
    }
    expect(wishes.calls).toBe(0);
  });

  it('another agent gets nothing', async () => {
    wishes.hits = [hit('h1', 'Text me only after 6', 'owner', 1)];
    expect(await saidAboutBeingTold('someone-else')).toEqual([]);
    expect(wishes.calls).toBe(0);
  });
});
