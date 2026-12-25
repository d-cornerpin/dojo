// Words a reply puts in quotation marks are checked against what the turn read: a quote found nowhere is sent back once.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kit = { db: null as unknown };
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), insertMessageIfAbsent: vi.fn(), insertEngineEventIfAbsent: vi.fn(),
}));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'away' }));
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => kit.db }));
vi.mock('../../../../../memory/kept-results.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../memory/kept-results.js')>();
  return {
    ...actual,
    // The pointer case: a result that points at an earlier call reads that call's whole result back.
    findToolResult: (agentId: string, toolUseId: string) =>
      toolUseId === 'call-1' ? { content: PAGE, toolName: 'web_fetch' } : actual.findToolResult(agentId, toolUseId),
  };
});

import { endTurn, fakeDb, modelSays } from './post-call-kit.js';
import { emptySteerQueue, enqueueSteer } from '../../../steer-queue.js';

const PAGE = 'The council met on Tuesday. The bridge will stay closed until the new\nsteel arrives from the mill in spring, the mayor said. Nobody objected.';
const READ = { name: 'web_fetch', content: PAGE, arguments: { url: 'https://example.com/news', prompt: 'the bridge' } };
const NOWHERE = 'The bridge will open again on the first of May';
/** The unsourced-quote steers fired by the end of this ending: their contents. */
const steersOf = async (reply: string, toolResults: Parameters<typeof endTurn>[1] = [READ], ...rest: unknown[]): Promise<string[]> => {
  const out = await endTurn(reply, toolResults, ...(rest as [Parameters<typeof endTurn>[2], Record<string, unknown>, Record<string, unknown>]));
  return out.state.steerQueue.fired.filter((e) => e.floor === 'unsourced-quote').map((e) => e.content);
};

beforeEach(() => { kit.db = fakeDb; modelSays(null); });

describe('a quote nothing read contains is sent back once', () => {
  it('ten quoted words found nowhere: one steer that names them', async () => {
    const steers = await steersOf(`The page says "${NOWHERE}".`);
    expect(steers).toHaveLength(1);
    expect(steers[0]).toContain('"the bridge will open again on the first of may"');
    expect(steers[0]).toContain('nothing you read this turn contains them');
  });

  it('a line that starts with "> " and is found nowhere: one steer', async () => {
    expect(await steersOf(`From the page:\n> ${NOWHERE}\nThat is all.`)).toHaveLength(1);
  });

  it('ten quoted words the page holds, across its line break: no steer', async () => {
    expect(await steersOf('It says "The bridge will stay closed until the new steel arrives from the mill".')).toEqual([]);
  });

  it("the person's own words may be quoted: no steer", async () => {
    const own = { lastUserMessageContent: `Is it true that ${NOWHERE} this year?` };
    expect(await steersOf(`You asked whether "${NOWHERE}".`, [READ], undefined, {}, own)).toEqual([]);
  });

  it('words the agent itself sent this turn may be quoted: no steer', async () => {
    const sent = { name: 'imessage_send', content: 'sent', arguments: { to: 'a', message: NOWHERE } };
    expect(await steersOf(`I texted him: "${NOWHERE}".`, [READ, sent])).toEqual([]);
  });

  it("words that stand only in the agent's own question to a read are no source: one steer", async () => {
    const asked = { ...READ, arguments: { url: 'https://example.com/news', prompt: `Does it say that ${NOWHERE}?` } };
    expect(await steersOf(`The page says "${NOWHERE}".`, [asked])).toHaveLength(1);
  });

  it('a turn that read nothing is never checked', async () => {
    expect(await steersOf(`I recall "${NOWHERE}".`, [])).toEqual([]);
    expect(await steersOf(`I recall "${NOWHERE}".`, [{ name: 'file_write', arguments: { path: '/tmp/a.md' } }])).toEqual([]);
  });

  it('a quote of five words is never checked', async () => {
    expect(await steersOf('It says "the bridge will open soon".')).toEqual([]);
  });

  it('once this check has steered in the turn, a second unsourced quote goes out', async () => {
    const already = enqueueSteer(emptySteerQueue(), { floor: 'unsourced-quote', content: '[System: earlier]', atLoop: 1 });
    expect(await steersOf(`The page says "${NOWHERE}".`, [READ], already)).toEqual(['[System: earlier]']);
  });
});

describe('what counts as a quotation, and as its source', () => {
  it('a closing comma inside the marks is not part of the words: no steer', async () => {
    expect(await steersOf('It says "the bridge will stay closed until the new steel arrives," and no more.')).toEqual([]);
  });

  it('skipped words marked "..." split the quote, and each part is in the page: no steer', async () => {
    const reply = 'It says "The council met on Tuesday. The bridge will stay closed ... steel arrives from the mill in spring, the mayor said."';
    expect(await steersOf(reply)).toEqual([]);
  });

  it('a string of ten words inside a fenced code block is not a quotation: no steer', async () => {
    expect(await steersOf('Here is the script:\n```js\nconst label = "the bridge will open again on the first of may";\n```\nRun it.')).toEqual([]);
  });

  it('curly marks in the reply, straight ones in what was read: no steer', async () => {
    const read = { ...READ, content: "The clerk wrote that nobody on the council's side objected to the plan at all." };
    expect(await steersOf('The clerk wrote “nobody on the council’s side objected to the plan at all”.', [read])).toEqual([]);
  });

  it('a long result shown as a pointer is compared whole: no steer', async () => {
    const kept = { name: 'file_read', content: '[the start and the end of a long file]', keptWhole: PAGE, arguments: { path: '/tmp/page.txt' } };
    expect(await steersOf('It says "The bridge will stay closed until the new steel arrives from the mill".', [kept])).toEqual([]);
  });

  it('a pointer to an earlier call is read as that call was: a quote it holds gets no steer, one found nowhere still does', async () => {
    const pointed = {
      name: 'web_fetch', sameAs: 'call-1', arguments: { url: 'https://example.com/news' },
      content: '[Engine: the same result as your identical call call-1 earlier; nothing changed. Read it again with tool_result_read({"id":"call-1"}) if you need it.]',
    };
    expect(await steersOf('It says "The bridge will stay closed until the new steel arrives from the mill".', [pointed])).toEqual([]);
    expect(await steersOf(`It says "${NOWHERE}".`, [pointed])).toHaveLength(1);
  });
});
