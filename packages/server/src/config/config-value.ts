import { getDb } from '../db/connection.js';

/** A config row's value, or null when there is none. */
export function getConfigValue(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM config WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

/** The one writer of a config row: inserts the key or replaces its value, and stamps the time. */
export function setConfigValue(key: string, value: string): void {
  getDb().prepare(`
    INSERT INTO config (key, value, updated_at) VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `).run(key, value);
}
