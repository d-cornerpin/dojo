// "None" chosen for the model that reads pictures stands at the next start; only a choice never made is filled in.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { setConfigValue } from '../../config/config-value.js';
import {
  FALLBACK_VISION_MODEL_CONFIG_KEY, autoConfigureFallbackVisionModelIfObvious, getConfiguredFallbackVisionModelId, setConfiguredFallbackVisionModelId,
} from '../vision-model.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('cloud', 'Cloud', 'openai', 'api_key')").run();
  mockDb.current.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, is_enabled, capabilities) VALUES ('sees', 'cloud', 'Sees', 'sees', 1, '["text","vision"]')`).run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the model that reads pictures', () => {
  it('is filled in when nothing was ever chosen', () => {
    autoConfigureFallbackVisionModelIfObvious();
    expect(getConfiguredFallbackVisionModelId()).toBe('sees');
  });

  it.each([
    ['the settings page', () => setConfigValue(FALLBACK_VISION_MODEL_CONFIG_KEY, '')],
    ['the setter', () => setConfiguredFallbackVisionModelId(null)],
  ])('stays none when none was chosen through %s', (_door, choose) => {
    choose();
    autoConfigureFallbackVisionModelIfObvious();
    expect(getConfiguredFallbackVisionModelId()).toBeNull();
  });
});
