// A TEXT DURING A LONG JOB GETS ONE HOLDING LINE IN THE AGENT'S VOICE, or the fixed engine line.
//
// The local writer says in its own words what it is busy with and that the text will be read when it
// can. An answer that breaks the rules (a number nobody gave it, the engine's own name, no first
// person, too long) or a call that fails, times out, or has no writer row is refused whole, and the
// one fixed line goes in its place. The last block drives the bridge's own poll, so the real
// channel's gates (who, which turn, how far the job moved) are the ones under test.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
const callModelSpy = vi.fn();
const noticeMock = vi.hoisted(() => vi.fn());
const runMock = vi.hoisted(() => vi.fn(async () => ''));
const wakeMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-holding-line', 'dojo.db'),
  };
});

vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

vi.mock('../../agent/agent-notice.js', () => ({ postAgentNotice: noticeMock }));

vi.mock('../../agent/model.js', async () => {
  const actual = await vi.importActual<typeof import('../../agent/model.js')>('../../agent/model.js');
  return { ...actual, callModel: (params: never) => callModelSpy(params) };
});

// The sends go through the recorded program (never a real Messages tool), and the wake the poll does
// when it reads a text is recorded instead of run.
vi.mock('../imessage-run.js', async (orig) => {
  const actual = await orig<typeof import('../imessage-run.js')>();
  return { ...actual, getImsgPath: () => null, runMessagesProgram: runMock };
});

vi.mock('../../agent/runtime.js', async (orig) => {
  const actual = await orig<typeof import('../../agent/runtime.js')>();
  return { ...actual, getAgentRuntime: () => ({ handleMessage: wakeMock }) };
});

import { runMigrations } from '../../db/migrations.js';
import { askIdForMessage, claimAsk, stampClaimingTurn } from '../../work/store.js';
import { insertMessage } from '../../memory/message-store.js';
import { openTurnContext, endTurnContext, turnContext } from '../../agent/turn-context.js';
import { STANDARD_WRITER_MODEL } from '../local-standard.js';
import { holdingLine, BUSY_ACK_TEXT } from '../../agent/v2/holding-line.js';
import { tellAgentWhatDojoSent } from '../../agent/dojo-voice.js';
import { homeDir } from '../../home.js';
import { startIMBridge, stopIMBridge } from '../imessage-bridge.js';
import { activeRuns, agentStartTimes } from '../../agent/shared-state.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { fakeMessagesDb } from './helpers/fake-messages-db.js';

const AGENT = 'courier';
const SENDER = '+16065550100';
const CONTACT = '+16065550144';
const FRIEND = '+16065550177';
const TURN = 7;
const TEXTS = ['does the new plumbing quote look right?'];
const db = (): Database.Database => mockDb.current!;
// A writer line that passes every acceptance rule: first person, no digits, no engine name, short.
const OWNER_LINE = 'I am laying out the catalog now and I will read your note when I can.';
// These counters never reset: the accepted-message ring and the tool-row ids are process-wide state.
let guidSeq = 0;
let turnSeq = 0;
let toolSeq = 0;

/** The owner's ask taken up by the running turn, titled the way the titler would have titled it. */
function ownerAskClaimedBy(turn: number): void {
  insertMessage({
    id: 'm-1', agentId: AGENT, role: 'user', content: 'can you lay out the catalog?',
    lane: 'owner', channel: 'dashboard', senderId: 'owner', authorized: true,
    conversationId: 'conv-1',
    inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
  } as never);
  claimAsk(askIdForMessage('m-1'), AGENT);
  stampClaimingTurn(askIdForMessage('m-1'), turn);
  db().prepare(
    `INSERT INTO turns (agent_id, turn_number, kind, root_kind, root_id, source_message_id, conv_key,
                        started_at, answered, effectful_calls, pickup_seq)
     VALUES (?, ?, 'user', 'ask', 'm-1', 'm-1', 'owner', datetime('now'), 0, 0, (SELECT COALESCE(MAX(seq), 0) FROM messages))`,
  ).run(AGENT, turn);
  db().prepare('UPDATE work SET title = ? WHERE id = ?').run('Lay out the catalog', askIdForMessage('m-1'));
  db().prepare("UPDATE agents SET status = 'working' WHERE id = ?").run(AGENT);
}

const answered = (content: string): void => {
  callModelSpy.mockResolvedValue({ content });
};
/** The facts the one call was given as its user message. */
const givenToModel = (): string =>
  (callModelSpy.mock.calls[0][0] as { messages: Array<{ content: string }> }).messages[0].content;

beforeEach(() => {
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  d.pragma('foreign_keys = ON');
  d.prepare(
    `INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Courier', 'idle', '1970-01-01')`,
  ).run(AGENT);
  d.prepare(
    `INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-1', ?, 'dashboard', 'owner')`,
  ).run(AGENT);
  d.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run('[{"address":"+16065550100","name":"Owner","is_primary":true}]');
  d.prepare(
    `INSERT INTO providers (id, name, type, base_url, auth_type, is_validated)
     VALUES ('ollama-local', 'Ollama', 'ollama', 'http://localhost:11434', 'none', 1)`,
  ).run();
  d.prepare(
    `INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled)
     VALUES ('m-writer', 'ollama-local', 'Standard writer', ?, '["chat"]', 1)`,
  ).run(STANDARD_WRITER_MODEL.tag);
  ownerAskClaimedBy(TURN);
  const ctx = openTurnContext(AGENT);
  ctx.turnNumber = TURN;
  callModelSpy.mockReset();
  noticeMock.mockClear();
});

afterEach(() => {
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a text that lands during a long job', () => {
  it('gets the one line the agent wrote itself, built from the job it is running', async () => {
    const line = "I'm laying out the catalog, and I'll look at your plumbing question when I can.";
    answered(`${line}\n`);
    const r = await holdingLine(AGENT, SENDER, TEXTS);
    expect(r).toEqual({ text: line, inAgentVoice: true });
    expect(givenToModel()).toContain('Lay out the catalog');
  });

  it('refuses a line carrying a number nobody gave the agent: the fixed line goes', async () => {
    // Every digit at once: no fence code (8 hex characters) can hold them all, so one is always new.
    answered("I'll read your plumbing note after 0123456789 pages of the catalog.");
    const r = await holdingLine(AGENT, SENDER, TEXTS);
    expect(r).toEqual({ text: BUSY_ACK_TEXT, inAgentVoice: false });
  });

  it('refuses a number that only the fence code holds: the fixed line goes', async () => {
    const fill = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((a: Uint8Array) => a.fill(0x55)) as never);
    try {
      answered("I'll get to your plumbing question in 5 minutes.");
      const r = await holdingLine(AGENT, SENDER, TEXTS);
      expect(r).toEqual({ text: BUSY_ACK_TEXT, inAgentVoice: false });
    } finally {
      fill.mockRestore();
    }
  });

  it('refuses a line that speaks as the engine: the fixed line goes', async () => {
    answered("I'm on the catalog; Dojo says your plumbing note will be read next.");
    const r = await holdingLine(AGENT, SENDER, TEXTS);
    expect(r).toEqual({ text: BUSY_ACK_TEXT, inAgentVoice: false });
  });

  it('refuses a line not written in the first person: the fixed line goes', async () => {
    answered('The catalog is open, and your plumbing note will be read when it closes.');
    const r = await holdingLine(AGENT, SENDER, TEXTS);
    expect(r).toEqual({ text: BUSY_ACK_TEXT, inAgentVoice: false });
  });

  it('refuses a line too long to be one short text: the fixed line goes', async () => {
    const long = 'I am laying out the catalog and will read your plumbing note when I can, '.repeat(4);
    expect(long.length).toBeGreaterThan(220);
    answered(long);
    const r = await holdingLine(AGENT, SENDER, TEXTS);
    expect(r).toEqual({ text: BUSY_ACK_TEXT, inAgentVoice: false });
  });

  it.each([[16_000, OWNER_LINE], [60_000, BUSY_ACK_TEXT]])('a writer that must load first and answers after %i ms: "%s"', async (ms, text) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const clock = vi.spyOn(AbortSignal, 'timeout').mockImplementation((budget) => {
      const c = new AbortController();
      setTimeout(() => c.abort(), budget);
      return c.signal;
    });
    try {
      callModelSpy.mockImplementation(({ abortSignal }: { abortSignal: AbortSignal }) => new Promise((resolve, reject) => {
        setTimeout(() => resolve({ content: OWNER_LINE }), ms);
        abortSignal.addEventListener('abort', () => reject(new Error('aborted')));
      }));
      const line = holdingLine(AGENT, SENDER, TEXTS);
      while (callModelSpy.mock.calls.length === 0) await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(ms);
      expect((await line).text).toBe(text);
    } finally {
      clock.mockRestore();
      vi.useRealTimers();
    }
  });

  it('a call that fails, a timeout included, gives the fixed line', async () => {
    callModelSpy.mockRejectedValue(new Error('The operation was aborted due to timeout'));
    const r = await holdingLine(AGENT, SENDER, TEXTS);
    expect(r).toEqual({ text: BUSY_ACK_TEXT, inAgentVoice: false });
  });

  it('with no local writer row, nothing is called and the fixed line goes', async () => {
    db().prepare("DELETE FROM models WHERE id = 'm-writer'").run();
    const r = await holdingLine(AGENT, SENDER, TEXTS);
    expect(r).toEqual({ text: BUSY_ACK_TEXT, inAgentVoice: false });
    expect(callModelSpy).not.toHaveBeenCalled();
  });
});

describe('what the agent is told about the line that went', () => {
  const told = (): { brief: string } => noticeMock.mock.calls[0][0] as { brief: string };

  it('any other line sent for the agent is still told as labeled as the Dojo', () => {
    tellAgentWhatDojoSent({
      agentId: AGENT, recipient: 'the owner (by iMessage)', text: BUSY_ACK_TEXT, why: 'as a holding line',
    });
    expect(noticeMock).toHaveBeenCalledTimes(1);
    expect(told().brief).toContain('labeled as the Dojo');
  });
});

describe('what the bridge sends while the agent is deep in a job', () => {
  const chatPath = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
  // The box is rebuilt per test, so its row ids restart; the addresses' chat rows are re-looked-up.
  let boxChatSeq = 0;
  let boxRowSeq = 0;
  const boxChats = new Map<string, number>();

  const pass = (): Promise<void> => vi.advanceTimersByTimeAsync(5_000);
  const flush = (): Promise<void> => vi.advanceTimersByTimeAsync(0);
  /** One pass, then room for everything it started (the line, the send, the telling) to settle. */
  const settle = async (): Promise<void> => {
    await pass();
    await flush();
    await flush();
    await flush();
  };
  const holdCalls = (): number =>
    callModelSpy.mock.calls.filter((c) => (c[0] as { purpose?: string }).purpose === 'holding_line').length;
  const sentText = (): string => JSON.stringify(runMock.mock.calls);
  const readRow = (needle: string): boolean =>
    db().prepare('SELECT 1 FROM messages WHERE content LIKE ? LIMIT 1').get(`%${needle}%`) !== undefined;
  const toldInOwnVoice = (): boolean => noticeMock.mock.calls.some((c) => {
    const brief = (c[0] as { brief?: string }).brief ?? '';
    return brief.includes('in your name') && brief.includes(OWNER_LINE) && !brief.includes('promised only');
  });
  const lineWritten = (): void => {
    callModelSpy.mockResolvedValue({ content: `${OWNER_LINE}\n` });
  };
  /** A model that only answers the holding-line call; the deferring tests hand it a release. */
  const answerOnlyLines = (): { done: (v: { content: string }) => void } => {
    const box: { done: (v: { content: string }) => void } = { done: () => {} };
    callModelSpy.mockImplementation((params: { purpose?: string }) =>
      params.purpose === 'holding_line'
        ? new Promise<{ content: string }>((res) => { box.done = res; })
        : Promise.resolve({ content: null }));
    return box;
  };

  function makeChatDb(): void {
    fs.rmSync(chatPath, { force: true });
    fakeMessagesDb(chatPath, []).close();
    boxChatSeq = 0;
    boxRowSeq = 0;
    boxChats.clear();
  }

  /** One text sitting in the box from `address`, dated this second of the faked clock. */
  function deliver(address: string, body: string): void {
    const chat = new Database(chatPath);
    let chatId = boxChats.get(address);
    if (chatId === undefined) {
      chatId = ++boxChatSeq;
      chat.prepare('INSERT INTO chat VALUES (?, ?)').run(chatId, address);
      boxChats.set(address, chatId);
    }
    const row = ++boxRowSeq;
    chat.prepare('INSERT INTO message (ROWID, text, is_from_me, date, cache_has_attachments, associated_message_type, item_type, guid) VALUES (?, ?, 0, ?, 0, 0, 0, ?)')
      .run(row, body, (Date.now() - 978_307_200_000) * 1e6, `b5-${++guidSeq}`);
    chat.prepare('INSERT INTO chat_message_join VALUES (?, ?)').run(chatId, row);
    chat.close();
  }

  /** One more tool row for the running turn: the job has moved on. */
  function addToolRow(): void {
    insertMessage({
      id: `b5-tool-${++toolSeq}`, agentId: AGENT, role: 'tool',
      content: 'a tool came back', turnNumber: TURN,
    } as never);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    makeChatDb();
    db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
      .run('[{"address":"+16065550100","name":"Owner","is_primary":true,"sharing_level":"open_book"},'
        + '{"address":"+16065550144","name":"Contact"},{"address":"+16065550177","name":"Friend","is_agent":true}]');
    db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(AGENT);
    clearPlatformConfigCache();
    db().prepare(
      `INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id)
       VALUES ('conv-owner-im', ?, 'imessage', 'imessage', ?)`,
    ).run(AGENT, SENDER);
    activeRuns.add(AGENT);
    // A turn start distinct per test, and behind the real clock the deliveries table stamps with.
    agentStartTimes.set(AGENT, Date.now() - ++turnSeq * 60_000);
    turnContext(AGENT)!.anyToolStartedThisTurn = true;
    startIMBridge(SENDER);
  });

  afterEach(() => {
    stopIMBridge();
    vi.useRealTimers();
    clearPlatformConfigCache();
    activeRuns.delete(AGENT);
    agentStartTimes.delete(AGENT);
    fs.rmSync(chatPath, { force: true });
    runMock.mockClear();
  });

  it('two texts from the owner in one pass: one model call, one send, told back in his name', async () => {
    lineWritten();
    deliver(SENDER, 'does the new plumbing quote look right?');
    deliver(SENDER, 'and can you check the copper fittings');
    await settle();
    expect(holdCalls()).toBe(1);
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(sentText()).toContain(OWNER_LINE);
    expect(toldInOwnVoice()).toBe(true);
  });

  it('the poll does not wait for the line: it keeps reading while the writer is still answering', async () => {
    const writer = answerOnlyLines();
    deliver(SENDER, 'does the new plumbing quote look right?');
    await pass();
    await flush();
    expect(holdCalls()).toBe(1);
    expect(runMock).not.toHaveBeenCalled();
    deliver(SENDER, 'and can you check the copper fittings');
    await pass();
    await flush();
    expect(readRow('copper fittings')).toBe(true);
    expect(holdCalls()).toBe(1);
    expect(runMock).not.toHaveBeenCalled();
    writer.done({ content: `${OWNER_LINE}\n` });
    await flush();
    await flush();
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(sentText()).toContain(OWNER_LINE);
  });

  it('a later text earns a new line only after the job moved on', async () => {
    lineWritten();
    deliver(SENDER, 'does the new plumbing quote look right?');
    await settle();
    expect(holdCalls()).toBe(1);
    expect(runMock).toHaveBeenCalledTimes(1);
    deliver(SENDER, 'also the brass taps');
    await pass();
    await flush();
    await flush();
    expect(holdCalls()).toBe(1);
    expect(runMock).toHaveBeenCalledTimes(1);
    addToolRow();
    deliver(SENDER, 'and the oak frame');
    await settle();
    expect(holdCalls()).toBe(2);
    expect(runMock).toHaveBeenCalledTimes(2);
    expect(sentText()).toContain(OWNER_LINE);
  });

  it('a turn that has started no tool sends nothing', async () => {
    lineWritten();
    turnContext(AGENT)!.anyToolStartedThisTurn = false;
    deliver(SENDER, 'does the new plumbing quote look right?');
    await settle();
    expect(holdCalls()).toBe(0);
    expect(runMock).not.toHaveBeenCalled();
  });

  it('once the agent has answered this conversation in the turn, nothing goes', async () => {
    db().prepare(
      `INSERT INTO deliveries (id, agent_id, tool, channel, conversation_id, outcome)
       VALUES ('b5-seed-answer', ?, 'imessage_send', 'imessage', 'conv-owner-im', 'delivered')`,
    ).run(AGENT);
    lineWritten();
    deliver(SENDER, 'does the new plumbing quote look right?');
    await settle();
    expect(holdCalls()).toBe(0);
    expect(runMock).not.toHaveBeenCalled();
    expect(noticeMock).not.toHaveBeenCalled();
  });

  it('a line that finishes after the turn ended is not sent', async () => {
    const writer = answerOnlyLines();
    deliver(SENDER, 'does the new plumbing quote look right?');
    await pass();
    await flush();
    expect(holdCalls()).toBe(1);
    // A newer turn is up before the line is ready: its question was not "what are you doing".
    agentStartTimes.set(AGENT, agentStartTimes.get(AGENT)! + 1);
    writer.done({ content: `${OWNER_LINE}\n` });
    await flush();
    await flush();
    expect(runMock).not.toHaveBeenCalled();
    expect(noticeMock).not.toHaveBeenCalled();
  });

  it('an approved contact gets the fixed Dojo line once, with no model call even for their own job', async () => {
    lineWritten();
    // The job being served right now is the contact's own request.
    db().prepare('UPDATE work SET title = ? WHERE id = ?')
      .run('Retitle the courier labels', askIdForMessage('m-1'));
    deliver(CONTACT, 'is the pickup still on for noon');
    await settle();
    expect(holdCalls()).toBe(0);
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(sentText()).toContain('your message arrived');
    expect(sentText()).not.toContain(OWNER_LINE);
    expect(noticeMock).toHaveBeenCalledTimes(1);
    addToolRow();
    deliver(CONTACT, 'the noon pickup needs a van');
    await pass();
    await flush();
    await flush();
    expect(holdCalls()).toBe(0);
    expect(runMock).toHaveBeenCalledTimes(1);
  });

  it('another Dojo agent is read and answered with nothing', async () => {
    wakeMock.mockClear();
    lineWritten();
    deliver(FRIEND, 'standing by for the courier lane');
    await settle();
    expect(readRow('standing by')).toBe(true);
    expect(holdCalls()).toBe(0);
    expect(runMock).not.toHaveBeenCalled();
    expect(noticeMock).not.toHaveBeenCalled();
    expect(wakeMock).toHaveBeenCalledTimes(1);
  });
});
