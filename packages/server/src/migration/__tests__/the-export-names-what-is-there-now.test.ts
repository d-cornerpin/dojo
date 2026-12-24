// The export counts the agents that are not dismissed and names an account only while it is connected.
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const db = new Database(':memory:');
db.exec(`CREATE TABLE agents (name TEXT, classification TEXT, model_id TEXT, status TEXT, agent_type TEXT);
  CREATE TABLE vault_entries (id TEXT); CREATE TABLE providers (name TEXT); CREATE TABLE config (key TEXT, value TEXT);
  CREATE TABLE google_accounts (email TEXT, connected INTEGER, kind TEXT, position INTEGER);
  CREATE TABLE microsoft_accounts (connected INTEGER);
  INSERT INTO agents VALUES ('Primary', 'primary', NULL, 'idle', 'persistent'), ('Helper', 'ronin', NULL, 'terminated', 'temp');
  INSERT INTO google_accounts VALUES (NULL, 0, 'agent', 0);
  INSERT INTO config VALUES ('gws_connected', 'true'), ('gws_account_email', 'a@example.com'), ('ms_connected', 'true');`);

vi.mock('../../db/connection.js', () => ({ getDb: () => db }));
vi.mock('../../gateway/routes/update.js', () => ({ getCurrentVersion: () => '0.0.0' }));
vi.mock('../../services/presence.js', () => ({ isImessageConfigured: () => false }));
vi.mock('../../services/ollama.js', () => ({ listOllamaModelNames: async () => [] }));

import { generateManifest } from '../manifest.js';

describe('the export', () => {
  it('leaves out dismissed agents and disconnected accounts', async () => {
    const { contents } = await generateManifest(0, [], [], 0);
    expect(contents.agents_count).toBe(1);
    expect(contents.agents.map((a) => a.name)).toEqual(['Primary']);
    expect(contents).toMatchObject({ google_workspace_connected: false, google_workspace_email: null, microsoft_connected: false });
  });
});
