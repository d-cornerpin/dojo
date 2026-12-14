// A technique can be pinned from the dashboard; a pinned technique changes only when the owner asks.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-pin-')) as string };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/message-store.js', () => ({ insertMessage: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { TECHNIQUES_DIR, createTechnique, getTechnique, recordTechniqueUse, updateTechnique } from '../store.js';
import { techniquesRouter } from '../../gateway/routes/techniques.js';
import { runRefusalGates } from '../../agent/v2/steps/execute/refusal-gates.js';
import { initState } from '../../agent/v2/state.js';
import { techniqueHandlers } from '../../agent/tools/cat/techniques.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';

const TRAINER = 'agent-trainer';
const MAIN = 'agent-main';
const ASK = 'Please change the pinnable steps. Thanks.';

let id = '';
beforeEach(() => {
  fs.rmSync(path.join(env.home, '.dojo'), { recursive: true, force: true });
  env.db = new Database(':memory:');
  runMigrations(env.db as Database.Database);
  const db = env.db as Database.Database;
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'trainer', 'idle', '{}', 'sensei')").run(TRAINER);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('trainer_agent_id', ?)").run(TRAINER);
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'main', 'idle', '{}', 'sensei')").run(MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  clearPlatformConfigCache();
  fs.mkdirSync(TECHNIQUES_DIR, { recursive: true });
  id = createTechnique({ name: 'pinnable', displayName: 'Pinnable', description: 'd', instructions: '# Pinnable\n\nSteps.', tags: [], validateReferences: false }).id;
  recordTechniqueUse([id], TRAINER); recordTechniqueUse([id], MAIN); // both have read it, so no unread warning
});
afterEach(() => { endTurnContext(MAIN); (env.db as Database.Database).close(); });
afterAll(() => { fs.rmSync(env.home, { recursive: true, force: true }); });

/** This turn of the main agent answers the owner's stored message `words`. */
function answering(words: string): void {
  (env.db as Database.Database).prepare(`INSERT INTO messages (id, agent_id, role, content, channel, conversation_id, sent_at, inbound_meta)
    VALUES ('msg-1', ?, 'user', ?, 'dashboard', 'conv-1', ?, ?)`)
    .run(MAIN, words, Math.floor(Date.now() / 1000) * 1000, JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }));
  openTurnContext(MAIN).root = { kind: 'ask', id: 'msg-1', sourceMessageId: 'msg-1', conversationId: 'conv-1' };
}

/** The real gates, then (when they refuse nothing) the real handler: the call's result text. */
async function call(agentId: string, name: 'update_technique' | 'delete_technique', args: Record<string, unknown>): Promise<string> {
  const tc = { id: 'call-1', name, arguments: args };
  const { refusal } = runRefusalGates(initState({ agentId, turnNumber: 1, lastUserMessageContent: null } as never) as never, tc as never,
    { agentId, turnNumber: 1, turnCtx: { refusedOnceSigs: new Set<string>() }, counterparty: null, result: { toolCalls: [tc] } } as never);
  return refusal ? refusal.content : (await techniqueHandlers[name]({ agentId, args } as never)).content;
}

const instructionsOf = (): string => fs.readFileSync(path.join(getTechnique(id)!.directoryPath, 'TECHNIQUE.md'), 'utf-8');
const NEW_STEPS = { instructions: '# Pinnable\n\nNew steps.', change_summary: 'new steps' };

describe('a pinned technique changes only when the owner asks', () => {
  it('the dashboard pins it, and the technique reads back pinned', async () => {
    expect(getTechnique(id)!.pinned).toBe(false);
    const res = await techniquesRouter.request(`/${id}`, { method: 'PUT', body: JSON.stringify({ pinned: true }) });
    expect((await res.json() as { ok: boolean }).ok).toBe(true);
    expect(getTechnique(id)!.pinned).toBe(true);
  });

  it('the Trainer\'s update without a quote is refused and the steps are unchanged', async () => {
    updateTechnique(id, { pinned: true });
    expect(await call(TRAINER, 'update_technique', { name: id, ...NEW_STEPS })).toMatch(/^\[Engine: nothing ran\]/);
    expect(instructionsOf()).toContain('Steps.');
    expect(instructionsOf()).not.toContain('New steps.');
  });

  it('the main agent with words that are not a whole sentence of the owner\'s message is refused', async () => {
    updateTechnique(id, { pinned: true });
    answering(ASK);
    expect(await call(MAIN, 'update_technique', { name: id, ...NEW_STEPS, user_quote: 'change the pinnable' })).toMatch(/^\[Engine: nothing ran\]/);
    expect(instructionsOf()).not.toContain('New steps.');
  });

  it('the main agent with the owner\'s exact sentence updates it, and it gets a new version', async () => {
    updateTechnique(id, { pinned: true });
    const before = getTechnique(id)!.version;
    answering(ASK);
    await call(MAIN, 'update_technique', { name: id, ...NEW_STEPS, user_quote: 'Please change the pinnable steps.' });
    expect(instructionsOf()).toContain('New steps.');
    expect(getTechnique(id)!.version).toBeGreaterThan(before);
  });

  it('deleting the pinned technique without a quote is refused and the row stays', async () => {
    updateTechnique(id, { pinned: true });
    expect(await call(TRAINER, 'delete_technique', { name: id })).toMatch(/^\[Engine: nothing ran\]/);
    expect(getTechnique(id)).not.toBeNull();
  });

  it('the owner saves new steps on the dashboard while it is pinned', async () => {
    updateTechnique(id, { pinned: true });
    const res = await techniquesRouter.request(`/${id}/instructions`, { method: 'PUT', body: JSON.stringify({ content: '# Pinnable\n\nOwner steps.', changeSummary: 'owner edit' }) });
    expect((await res.json() as { ok: boolean }).ok).toBe(true);
    expect(instructionsOf()).toContain('Owner steps.');
  });

  it('an unpinned technique updates as today', async () => {
    await call(TRAINER, 'update_technique', { name: id, ...NEW_STEPS });
    expect(instructionsOf()).toContain('New steps.');
  });
});
