// A migrated scratch Dojo for the dreaming-cycle tests: a main agent, the Dreamer, one model with a small window.
// Each test file mocks the connection, the platform ids, the runtime and the broadcast before importing this.
import Database from 'better-sqlite3';
import { runMigrations } from '../../../db/migrations.js';
import { archiveConversation } from '../../archive-store.js';

export function seedDreamWorld(db: Database.Database, contextWindow: number): void {
  runMigrations(db);
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai-compatible', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
              VALUES ('m', 'p', 'M', 'm', '["text"]', ?, 4096, 1)`).run(contextWindow);
  db.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('primary', 'Main', 'm', 'idle', '{}')").run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, parent_agent, config) VALUES ('dreamer', 'Dreamer', 'm', 'idle', 'primary', '{}')").run();
}

/** One archived conversation of `count` long messages about the garden plan. */
export function archiveGardenTalk(count: number): string {
  const messages = Array.from({ length: count }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user',
    content: `Step ${i} of the garden plan: ${'the raised beds need compost and a drip line before spring planting. '.repeat(14)}`,
    createdAt: '2026-11-17 09:00:00' }));
  return archiveConversation({ agentId: 'primary', messages, messageCount: count, tokenCount: count * 250, earliestAt: '2026-11-17 09:00:00', latestAt: '2026-11-17 10:00:00' });
}
