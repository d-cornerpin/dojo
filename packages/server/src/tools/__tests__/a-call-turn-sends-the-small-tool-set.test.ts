// A phone call turn answers the caller quickly: its request carries the always-loaded head plus only the
// tools THIS turn loads. Every other turn keeps the whole session set, and the remembered tool size is
// keyed on what the request of now carries, so a small call-turn array is never sized for a dashboard one.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));

vi.mock('../tool-doc-read.js', () => ({
  readToolDoc: () => null,
  getToolsDir: () => '/tmp/nope',
  TOOLS_DIR: '/tmp/nope',
}));

import { markToolsLoaded, resetSessionToolSetsForTests } from '../tool-session-set.js';
import {
  executeLoadToolDocs, partitionToolsForApiCall, rehydrateSessionToolsFromHistory, resetRehydrationForTests,
} from '../tool-docs.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { toolSurfaceKey } from '../../memory/assembled-estimate-cache.js';
import type { TurnAddress } from '../../agent/v2/turn-address.js';
import type { ToolDefinition } from '@dojo/shared';

const AGENT = 'call-small-set-agent';

function freshDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE agents (id TEXT PRIMARY KEY, session_started_at TEXT, always_loaded_tools TEXT, classification TEXT);
    CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE messages (
      rowid_alias INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT, agent_id TEXT, role TEXT, content TEXT, created_at INTEGER, turn_number INTEGER
    );
  `);
  db.prepare('INSERT INTO agents (id, session_started_at) VALUES (?, NULL)').run(AGENT);
  return db;
}

// Small fake tools: an always-loaded head, and two extras the session already carries into this test.
const def = (name: string): ToolDefinition =>
  ({ name, description: `d ${name}`, input_schema: { type: 'object', properties: {} } }) as ToolDefinition;
const PERMITTED = ['alpha_tool', 'beta_tool', 'load_tool_docs', 'extra_one', 'extra_two'].map(def);
const ALWAYS_LOADED = ['alpha_tool', 'beta_tool'];
// What the request carries with no session extras at all (`load_tool_docs` joins the head itself).
const HEAD = ['alpha_tool', 'beta_tool', 'load_tool_docs'];

const requestNames = () =>
  partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS_LOADED).tools.map((t) => t.name);

/** A person address on the channel this turn came in on. */
function addressOn(channel: 'phone' | 'dashboard'): TurnAddress {
  const phone = channel === 'phone';
  return {
    kind: 'person', name: 'the caller', relation: 'owner', isOwner: true,
    senderId: null, threadId: null,
    inboundChannel: channel,
    boundChannel: phone ? 'phone' : null,
    inboundContext: null,
    deliveryChannel: phone ? 'phone' : 'dashboard',
    routed: phone, autoRoutes: phone, heldWake: false,
  };
}

beforeEach(() => {
  mockDb.current = freshDb();
  resetSessionToolSetsForTests();
  // Two extras loaded in earlier chats, marked before any turn is open.
  markToolsLoaded(AGENT, ['extra_one', 'extra_two']);
});

afterEach(() => {
  endTurnContext(AGENT);
  mockDb.current = null;
});

describe('a call turn sends the small tool set', () => {
  it('carries the head only, and the extra it loads this turn joins it', () => {
    openTurnContext(AGENT).address = addressOn('phone');

    // The session's two extras stay out of the caller's request.
    expect(requestNames()).toEqual(HEAD);

    // The load door stays one `load_tool_docs` call away; what this turn loads is now sent.
    executeLoadToolDocs(AGENT, ['extra_one'], PERMITTED);
    expect(requestNames()).toEqual([...HEAD, 'extra_one']);
    endTurnContext(AGENT);
  });

  it('every other turn still carries the whole session set', () => {
    openTurnContext(AGENT).address = addressOn('dashboard');

    expect(requestNames()).toEqual([...HEAD, 'extra_one', 'extra_two']);
    endTurnContext(AGENT);
  });

  it('the remembered tool size belongs to the array that is sent: a call turn never shares the key', () => {
    openTurnContext(AGENT).address = addressOn('phone');
    const callKey = toolSurfaceKey(AGENT, 'model-x');
    endTurnContext(AGENT);

    openTurnContext(AGENT).address = addressOn('dashboard');
    const dashboardKey = toolSurfaceKey(AGENT, 'model-x');
    endTurnContext(AGENT);

    expect(callKey).not.toBe(dashboardKey);
  });

  it('a replay after a restart fills the session set, not the call turn that replays it', () => {
    // An earlier `load_tool_docs` is on record, and the process is fresh: the session set starts empty.
    mockDb.current!.prepare(
      'INSERT INTO messages (id, agent_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run('m_record', AGENT, 'assistant', JSON.stringify(
      [{ type: 'tool_use', id: 'c_record', name: 'load_tool_docs', input: { tools: ['extra_one', 'extra_two'] } }],
    ), 1_700_000_000_000);
    resetSessionToolSetsForTests();
    resetRehydrationForTests(AGENT);

    // Preflight replays the record inside the turn; the replayed names are not loads of this turn,
    // so the caller's request stays the head.
    openTurnContext(AGENT).address = addressOn('phone');
    rehydrateSessionToolsFromHistory(AGENT);
    expect(requestNames()).toEqual(HEAD);
    endTurnContext(AGENT);

    // The replay landed in the session set: the next turn carries the replayed names.
    openTurnContext(AGENT).address = addressOn('dashboard');
    expect(requestNames()).toEqual([...HEAD, 'extra_one', 'extra_two']);
    endTurnContext(AGENT);
  });
});
