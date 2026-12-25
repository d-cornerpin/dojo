// A running agent's model is judged by its own floor: a helper (an agent with a parent) at 32K, a main agent at
// 64K; a judgement made for no agent in particular keeps the main floor.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
}));
const frames: Array<{ error?: string; cardKey?: string; cardClass?: string }> = [];
vi.mock('../../gateway/ws.js', () => ({
  broadcast: (f: { type: string; error?: string; cardKey?: string; cardClass?: string }) => { if (f.type === 'chat:error') frames.push(f); },
  stampPersistedRow: (e: unknown) => e,
}));

import { runMigrations } from '../../db/migrations.js';
import { HELPER_MIN_WINDOW, MAIN_MODEL_MIN_WINDOW, floorFor, moveAgentsOffSmallModels, strandedBy, reassignAffectedAgents, cheapestAgentModel } from '../main-model-floor.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { standingSkip } from '../../router/standing-filters.js';
import type { TierModelRow } from '../../router/tier-chain.js';

const db = (): Database.Database => mockDb.current!;
const seedModel = (id: string, window: number | null, enabled = 1, cost = 1): void => {
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, input_cost_per_m, is_enabled, created_at, updated_at)
    VALUES (?, 'p', ?, ?, '["text","tools"]', ?, 1024, ?, ?, datetime('now'), datetime('now'))`).run(id, `Model ${id}`, id, window, cost, enabled);
};
const seedAgent = (id: string, modelId: string, parentAgent?: string): void => {
  db().prepare(`INSERT INTO agents (id, name, model_id, status, config, spawn_depth, parent_agent, created_by, created_at, updated_at)
    VALUES (?, ?, ?, 'idle', '{}', 0, ?, 'owner', datetime('now'), datetime('now'))`).run(id, id, modelId, parentAgent ?? null);
};
const modelOf = (id: string): string => (db().prepare('SELECT model_id FROM agents WHERE id = ?').get(id) as { model_id: string }).model_id;
const m40Row = (): TierModelRow => ({ model_id: 'm40', provider_id: 'p', api_model_id: 'm40', priority: 0, input_cost_per_m: 1, output_cost_per_m: 1 });

beforeEach(() => {
  frames.length = 0;
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at) VALUES ('p', 'P', 'openai-compatible', 'http://127.0.0.1:1/v1', 'none', 1, datetime('now'), datetime('now'))").run();
  seedModel('m40', 40_000);
  seedModel('big', 128_000, 1, 3);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a running agent judged by its own floor', () => {
  it('at start a helper on a 40K model stays, the main agent on it moves, and only the main agent is named', async () => {
    seedAgent('main', 'm40');
    seedAgent('helper', 'm40', 'main');
    await moveAgentsOffSmallModels();
    expect([modelOf('main'), modelOf('helper')]).toEqual(['big', 'm40']);
    expect(frames).toHaveLength(1);
    expect(frames[0].error).toMatch(/main \(from Model m40\) to Model big/);
    expect(frames[0].error).not.toContain('helper');
  });

  it('a helper under its own 32K floor moves at start to the cheapest model that reaches that floor', async () => {
    seedModel('tiny20', 20_000);
    seedAgent('main', 'tiny20');
    seedAgent('helper', 'tiny20', 'main');
    await moveAgentsOffSmallModels();
    expect([modelOf('main'), modelOf('helper')]).toEqual(['big', 'm40']);
    expect(frames[0].error).toMatch(/helper \(from Model tiny20\) to Model m40.*main \(from Model tiny20\) to Model big/);
  });

  it('a helper still moves to the model the main agent is leaving when that one fits it, and the card says so', async () => {
    seedModel('tiny20', 20_000);
    seedAgent('main', 'm40');
    seedAgent('helper', 'tiny20', 'main');
    await moveAgentsOffSmallModels();
    expect([modelOf('main'), modelOf('helper')]).toEqual(['big', 'm40']);
    expect(frames[0].error).toMatch(/helper \(from Model tiny20\) to Model m40/);
  });

  it('switching a model off is allowed when a smaller model can still run the helpers on it, and they move there', async () => {
    seedModel('mid', 48_000, 1, 2);
    db().prepare("UPDATE models SET is_enabled = 0 WHERE id = 'big'").run();
    seedAgent('main', 'big');
    seedAgent('helper', 'mid', 'main');
    expect(await strandedBy(['mid'])).toEqual([]);
    expect(await reassignAffectedAgents(['mid'], await cheapestAgentModel(['mid']))).toEqual({ agentsMoved: 1, agentsWithoutModel: 0 });
    expect(modelOf('helper')).toBe('m40');
    db().prepare("UPDATE agents SET model_id = 'mid' WHERE id = 'main'").run();
    expect(await strandedBy(['mid'])).toEqual(['main']);
  });

  it('a helper whose parent was purged is still a helper', () => {
    seedAgent('helper', 'm40');
    db().prepare("UPDATE agents SET spawn_depth = 2 WHERE id = 'helper'").run();
    expect(floorFor('helper')).toBe(HELPER_MIN_WINDOW);
  });

  it('the standing filters judge an m40 model by the agent they are picking for', () => {
    seedAgent('main', 'big');
    seedAgent('helper', 'm40', 'main');
    expect(standingSkip(m40Row(), ['tools'], 'helper')).toBeNull();
    expect(standingSkip(m40Row(), ['tools'], 'main')).toBe('too_small');
    expect(standingSkip(m40Row(), ['tools'])).toBe('too_small');
  });

  it('floorFor answers the helper floor for a helper and the main floor for anyone else', () => {
    seedAgent('main', 'big');
    seedAgent('helper', 'big', 'main');
    expect(floorFor('helper')).toBe(HELPER_MIN_WINDOW);
    expect(floorFor('main')).toBe(MAIN_MODEL_MIN_WINDOW);
    expect(floorFor('nobody')).toBe(MAIN_MODEL_MIN_WINDOW);
    expect(floorFor()).toBe(MAIN_MODEL_MIN_WINDOW);
  });

  it('the Healer has a parent but is a service agent, so the main floor judges it and a 40K model moves at start', async () => {
    seedAgent('main', 'big');
    seedAgent('healer', 'm40', 'main');
    clearPlatformConfigCache();
    expect(floorFor('healer')).toBe(MAIN_MODEL_MIN_WINDOW);
    await moveAgentsOffSmallModels();
    expect(modelOf('healer')).toBe('big');
  });
});
