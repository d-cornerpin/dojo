// Rewriting the steps or files of a technique the agent has not read this session is warned once; the identical repeat runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-unread-')) as string };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/message-store.js', () => ({ insertMessage: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { TECHNIQUES_DIR, createTechnique, getTechnique } from '../store.js';
import { runRefusalGates } from '../../agent/v2/steps/execute/refusal-gates.js';
import { initState } from '../../agent/v2/state.js';
import { techniqueHandlers } from '../../agent/tools/cat/techniques.js';
import { executeTool } from '../../agent/tools/index.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';

const TRAINER = 'agent-trainer';
const SESSION = '2026-06-01 12:00:00';
const db = (): Database.Database => env.db as Database.Database;

let id = '';
beforeEach(() => {
  fs.rmSync(path.join(env.home, '.dojo'), { recursive: true, force: true });
  env.db = new Database(':memory:');
  runMigrations(db());
  db().prepare("INSERT INTO agents (id, name, status, config, classification, session_started_at) VALUES (?, 'trainer', 'idle', '{}', 'sensei', ?)").run(TRAINER, SESSION);
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('trainer_agent_id', ?)").run(TRAINER);
  clearPlatformConfigCache();
  fs.mkdirSync(TECHNIQUES_DIR, { recursive: true });
  id = createTechnique({ name: 'unread', displayName: 'Unread', description: 'd', instructions: '# Unread\n\nSteps.', tags: [], validateReferences: false }).id;
  openTurnContext(TRAINER);
});
afterEach(() => { endTurnContext(TRAINER); db().close(); });
afterAll(() => { fs.rmSync(env.home, { recursive: true, force: true }); });

/** The real gates with this turn's `sigs`, then (when they refuse nothing) the real handler: the call's result text. */
async function update(args: Record<string, unknown>, sigs = new Set<string>()): Promise<string> {
  const tc = { id: 'call-1', name: 'update_technique', arguments: args };
  const { refusal } = runRefusalGates(initState({ agentId: TRAINER, turnNumber: 1, lastUserMessageContent: null } as never) as never, tc as never,
    { agentId: TRAINER, turnNumber: 1, turnCtx: { refusedOnceSigs: sigs }, counterparty: null, result: { toolCalls: [tc] } } as never);
  return refusal ? refusal.content : (await techniqueHandlers.update_technique({ agentId: TRAINER, args } as never)).content;
}

const steps = (): string => fs.readFileSync(path.join(getTechnique(id)!.directoryPath, 'TECHNIQUE.md'), 'utf-8');
const NEW_STEPS = (): Record<string, unknown> => ({ name: id, instructions: '# Unread\n\nNew steps.', change_summary: 'new steps' });
const usedAt = (when: string): void => {
  db().prepare("INSERT INTO technique_usage (id, technique_id, agent_id, used_at) VALUES ('u1', ?, ?, ?)").run(id, TRAINER, when);
};

describe('an edit to a technique the agent has not read this session is warned once', () => {
  it('new steps without a read are warned and nothing changes', async () => {
    expect(await update(NEW_STEPS())).toMatch(/^\[Engine: nothing ran\] You have not read "Unread"/);
    expect(steps()).not.toContain('New steps.');
  });

  it('the identical call again in the same turn runs and makes a new version', async () => {
    const sigs = new Set<string>();
    await update(NEW_STEPS(), sigs);
    const before = getTechnique(id)!.version;
    await update(NEW_STEPS(), sigs);
    expect(steps()).toContain('New steps.');
    expect(getTechnique(id)!.version).toBeGreaterThan(before);
  });

  it('after reading it this session there is no warning', async () => {
    await executeTool(TRAINER, { id: 'call-read', name: 'technique_read', arguments: { name: id, action: 'section', lines: '1-5' } });
    await update(NEW_STEPS());
    expect(steps()).toContain('New steps.');
  });

  it('the agent that saved it this session is not warned', async () => {
    id = createTechnique({ name: 'mine', displayName: 'Mine', description: 'd', instructions: '# Mine\n\nSteps.', tags: [], validateReferences: false, authorAgentId: TRAINER }).id;
    await update({ name: id, instructions: '# Mine\n\nNew steps.', change_summary: 'new steps' });
    expect(steps()).toContain('New steps.');
  });

  it('a description-only update is not warned', async () => {
    expect(await update({ name: id, description: 'better', change_summary: 'words' })).not.toMatch(/^\[Engine: nothing ran\]/);
    expect(getTechnique(id)!.description).toBe('better');
  });

  it('a read from before the session began no longer counts', async () => {
    usedAt('2026-05-01 12:00:00');
    expect(await update(NEW_STEPS())).toMatch(/^\[Engine: nothing ran\]/);
  });

  it('an agent whose session never began counts an old read', async () => {
    db().prepare('UPDATE agents SET session_started_at = NULL WHERE id = ?').run(TRAINER);
    usedAt('2020-01-01 00:00:00');
    await update(NEW_STEPS());
    expect(steps()).toContain('New steps.');
  });
});
