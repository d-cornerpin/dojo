// Settings, Security asks one question in plain words: where can my data leave this Mac right now?
// `whereDataLeaves()` answers it as a fixed-order list, driven in a scratch home with the real database.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'where-data-leaves-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const { whereDataLeaves } = await import('../capability-registry.js');
const { configRouter } = await import('../../gateway/routes/config.js');
const { setSearchConfig, setProviderCredential } = await import('../../config/loader.js');
const { setConfigValue } = await import('../../config/config-value.js');
const { insertGoogleAccount } = await import('../../google/accounts.js');
const { insertMicrosoftAccount } = await import('../../microsoft/accounts.js');

beforeAll(() => {
  migrations.runMigrations();
});
afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

const db = () => connection.getDb();
const addProvider = (id: string, name: string, type: string, baseUrl: string | null): void => {
  db().prepare('INSERT INTO providers (id, name, type, base_url, auth_type) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, type, baseUrl, 'api_key');
};
const addModel = (id: string, providerId: string, enabled: boolean): void => {
  db().prepare('INSERT INTO models (id, provider_id, name, api_model_id, is_enabled) VALUES (?, ?, ?, ?, ?)')
    .run(id, providerId, 'Model', 'model', enabled ? 1 : 0);
};

describe('where data leaves this Mac', () => {
  it('lists only the seeded System provider when nothing else is set up', () => {
    // Migrations seed a 'System' provider (type anthropic, no base_url) with an enabled 'auto' model, so by the
    // rule "a cloud type with no base_url counts as leaving", it is listed even in a virgin home.
    expect(whereDataLeaves()).toEqual([
      { what: 'Your conversations with agents on its models', where: 'System' },
    ]);
  });

  it('lists a provider whose models leave this Mac, and not one that stays or has no enabled model', () => {
    addProvider('p-cloud', 'Cloud', 'openai', null);
    addModel('m-cloud', 'p-cloud', true);
    addProvider('p-local', 'Local', 'ollama', 'http://localhost:11434');
    addModel('m-local', 'p-local', true);
    addProvider('p-idle', 'Idle', 'openai-compatible', null);
    addModel('m-idle', 'p-idle', false);

    expect(whereDataLeaves()).toEqual([
      { what: 'Your conversations with agents on its models', where: 'Cloud' },
      { what: 'Your conversations with agents on its models', where: 'System' },
    ]);
  });

  it('names the host when the memories are indexed somewhere that is not this Mac', () => {
    setConfigValue('embedding_config', JSON.stringify({
      provider: 'ollama', model: 'nomic-embed-text', dimensions: 768,
      baseUrl: 'http://192.168.1.50:11434', batchSize: 50,
    }));

    expect(whereDataLeaves()).toContainEqual({
      what: 'Your memories, to index them for search', where: '192.168.1.50',
    });
  });

  it('adds the dashboard, search and spoken-replies lines when those doors open', () => {
    setConfigValue('tunnel_enabled', 'true');
    setSearchConfig('brave', 'k');
    setProviderCredential('hume', 'hume-test-key-1');
    setConfigValue('voice.tts_engine', 'cloud');
    setConfigValue('voice.cloud_voice', 'Some Voice');

    const exits = whereDataLeaves();
    expect(exits).toContainEqual({ what: 'Your dashboard, reachable from outside', where: 'Cloudflare' });
    expect(exits).toContainEqual({ what: 'Search words', where: 'Brave Search' });
    expect(exits).toContainEqual({ what: 'Spoken replies', where: 'Hume' });
  });

  it('lists the lines in the fixed order: providers, mailboxes, teams, dashboard, search, voice, memories', () => {
    insertGoogleAccount({ kind: 'agent', email: 'owner@example.com', connected: true, watchEmail: true, sendEmail: true });
    insertMicrosoftAccount({ kind: 'agent', email: 'work@example.com', accountType: 'entra', connected: true });

    expect(whereDataLeaves()).toEqual([
      { what: 'Your conversations with agents on its models', where: 'Cloud' },
      { what: 'Your conversations with agents on its models', where: 'System' },
      { what: 'Mail read and sent', where: 'owner@example.com (Google)' },
      { what: 'Mail read and sent', where: 'work@example.com (Microsoft)' },
      { what: 'Teams messages read and sent', where: 'Microsoft Teams' },
      { what: 'Your dashboard, reachable from outside', where: 'Cloudflare' },
      { what: 'Search words', where: 'Brave Search' },
      { what: 'Spoken replies', where: 'Hume' },
      { what: 'Your memories, to index them for search', where: '192.168.1.50' },
    ]);
  });

  it('serves the same list to the owner over GET /data-exits', async () => {
    const res = await configRouter.request('/data-exits');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, data: whereDataLeaves() });
  });

  it('holds one line for a name when a provider that stays shares it with one that leaves', () => {
    addProvider('p-twin-local', 'Twin', 'ollama', 'http://localhost:11434');
    addModel('m-twin-local', 'p-twin-local', true);
    addProvider('p-twin-remote', 'Twin', 'openai-compatible', 'http://192.168.1.50:8000');
    addModel('m-twin-remote', 'p-twin-remote', true);

    const exits = whereDataLeaves();
    expect(exits.filter((e) => e.where === 'Twin')).toEqual([
      { what: 'Your conversations with agents on its models', where: 'Twin' },
    ]);
  });
});
