// The health list is read every few seconds while its page is open. A keyless server nothing else calls is still
// re-tried from it, but only once its wait has stood a while, not on every read.
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../../db/connection.js', () => ({ getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => '' }));
vi.mock('../../ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { servicesRouter } from '../services.js';
import { EVERY_AGENT, markWaiting, spanWaitsForAWriter, writerPassedOver } from '../../../memory/writer.js';

describe('GET /providers/health with a summary waiting on a keyless server', () => {
  it('leaves a fresh wait alone and re-tries one that has stood for minutes', async () => {
    const db = new Database(':memory:');
    h.db = db;
    runMigrations();
    db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('local', 'Local server', 'openai-compatible', 'none')").run();
    db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
      VALUES ('m1', 'local', 'Model', 'model', '["text"]', 32000, 1)`).run();
    db.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('a1', 'A worker agent', 'm1', 'idle', '{}')").run();
    markWaiting(EVERY_AGENT, 'm1', '', 'not-answering');
    expect(spanWaitsForAWriter('a1')).toBe(true);
    const read = async () => { await servicesRouter.request('/providers/health'); return writerPassedOver('m1', 'a1'); };

    expect(await read()).toBe(true);
    db.prepare("UPDATE healer_state SET at_ms = at_ms - 360000 WHERE scope LIKE 'writer_wait.%'").run();
    expect(await read()).toBe(false);
  });
});
