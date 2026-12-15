// A helper may not change techniques at all; it hears the executor's "reserved for the trainer" refusal, never the change gate's advice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-helper-')) as string };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/message-store.js', () => ({ insertMessage: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { TECHNIQUES_DIR, createTechnique, getTechnique, recordTechniqueUse, updateTechnique } from '../store.js';
import { runRefusalGates } from '../../agent/v2/steps/execute/refusal-gates.js';
import { initState } from '../../agent/v2/state.js';
import { techniqueHandlers } from '../../agent/tools/cat/techniques.js';

const TRAINER = 'agent-trainer';
const MAIN = 'agent-main';
const HELPER = 'agent-helper';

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
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'helper', 'idle', '{}', 'apprentice')").run(HELPER);
  clearPlatformConfigCache();
  fs.mkdirSync(TECHNIQUES_DIR, { recursive: true });
  id = createTechnique({ name: 'pinnable', displayName: 'Pinnable', description: 'd', instructions: '# Pinnable\n\nSteps.', tags: [], validateReferences: false }).id;
  recordTechniqueUse([id], TRAINER); recordTechniqueUse([id], MAIN); // the helper has not read it, so the unread branch would reach it
});
afterEach(() => { (env.db as Database.Database).close(); });
afterAll(() => { fs.rmSync(env.home, { recursive: true, force: true }); });

/** The real gates, then (when they refuse nothing) the real handler: the call's result text. */
async function call(agentId: string, name: 'update_technique', args: Record<string, unknown>): Promise<string> {
  const tc = { id: 'call-1', name, arguments: args };
  const { refusal } = runRefusalGates(initState({ agentId, turnNumber: 1, lastUserMessageContent: null } as never) as never, tc as never,
    { agentId, turnNumber: 1, turnCtx: { refusedOnceSigs: new Set<string>() }, counterparty: null, result: { toolCalls: [tc] } } as never);
  return refusal ? refusal.content : (await techniqueHandlers[name]({ agentId, args } as never)).content;
}

const instructionsOf = (): string => fs.readFileSync(path.join(getTechnique(id)!.directoryPath, 'TECHNIQUE.md'), 'utf-8');
const NEW_STEPS = { instructions: '# Pinnable\n\nNew steps.', change_summary: 'new steps' };
const RESERVED = 'reserved for the trainer agent';

describe('a helper that may not change techniques hears why', () => {
  it('the helper\'s update on a pinned technique gets the reserved-for-the-trainer refusal, and the steps are unchanged', async () => {
    updateTechnique(id, { pinned: true });
    const out = await call(HELPER, 'update_technique', { name: id, ...NEW_STEPS });
    expect(out).toContain(RESERVED);
    expect(out).not.toMatch(/^\[Engine: nothing ran\]/);
    expect(instructionsOf()).toContain('Steps.');
    expect(instructionsOf()).not.toContain('New steps.');
  });

  it('the helper\'s first update with new steps on an unread, unpinned technique gets that same refusal, not a have-not-read warning', async () => {
    const out = await call(HELPER, 'update_technique', { name: id, ...NEW_STEPS });
    expect(out).toContain(RESERVED);
    expect(out).not.toContain('have not read');
    expect(instructionsOf()).not.toContain('New steps.');
  });

  it('the Trainer\'s update on the same pinned technique without a quote is still refused as pinned', async () => {
    updateTechnique(id, { pinned: true });
    expect(await call(TRAINER, 'update_technique', { name: id, ...NEW_STEPS })).toMatch(/^\[Engine: nothing ran\]/);
    expect(instructionsOf()).not.toContain('New steps.');
  });
});
