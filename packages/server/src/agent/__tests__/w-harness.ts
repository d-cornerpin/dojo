import Database from 'better-sqlite3';
import { vi } from 'vitest';
import { STANDARD_WRITER_MODEL, STANDARD_DECISION_MODEL } from '../../services/local-standard.js';
export const WRITER = STANDARD_WRITER_MODEL.tag, DECIDER = STANDARD_DECISION_MODEL.tag, EMBEDDER = 'nomic-embed-text', AGENT = 'small-agent:3b';
export function seed(db: Database.Database, url: string): void {
  db.prepare(`INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, created_at, updated_at) VALUES ('local', 'Local', 'ollama', ?, 'none', 1, datetime('now'), datetime('now'))`).run(url);
  const m = db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, thinking_enabled, num_ctx_recommended, is_enabled, created_at, updated_at)
    VALUES (?, 'local', ?, ?, ?, 262144, 8192, 0, 28672, 1, datetime('now'), datetime('now'))`);
  m.run('m-writer', 'Writer', WRITER, '["chat","vision"]'); m.run('m-decider', 'Decider', DECIDER, '["decision"]'); m.run('m-agent', 'Small', AGENT, '["chat","tools"]');
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at) VALUES ('a1', 'Fixture', 'm-agent', 'idle', '{}', datetime('now'), datetime('now'))`).run();
}
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
void vi;
