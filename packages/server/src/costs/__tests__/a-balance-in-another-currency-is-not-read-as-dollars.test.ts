// The DeepSeek warning is in dollars, so an account with no dollar row is not compared with it or told in dollars.
import { describe, it, expect, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as unknown }));
const told = vi.hoisted(() => [] as string[]);
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, getDbPath: () => ':memory:' }));
vi.mock('../../config/loader.js', () => ({ getProviderCredential: () => 'fake' }));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: async () => {} }));
vi.mock('../../healer/owner-notices.js', () => ({
  tellOwner: (_key: string, words: string) => { told.push(words); },
  ownerConditionCleared: () => {},
}));

import { runMigrations } from '../../db/migrations.js';
import { checkProviderBalances } from '../provider-balance-check.js';

afterEach(() => vi.unstubAllGlobals());

async function checkWith(currency: string): Promise<string[]> {
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations(db);
  db.prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES ('ds', 'DeepSeek', 'openai-compatible', 'https://api.deepseek.com', 'api_key', 1)").run();
  told.length = 0;
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ balance_infos: [{ currency, total_balance: '2' }] })));
  await checkProviderBalances();
  return [...told];
}

describe('a DeepSeek balance', () => {
  it('in dollars below the threshold is told', async () => {
    expect(await checkWith('USD')).toEqual([expect.stringContaining('$2.00')]);
  });

  it('in another currency only is not', async () => {
    expect(await checkWith('CNY')).toEqual([]);
  });
});
