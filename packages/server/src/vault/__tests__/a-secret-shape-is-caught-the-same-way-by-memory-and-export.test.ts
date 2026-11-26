// One list of key shapes: a memory holding one is refused and a technique export blanks it. Neither check lets
// through a shape it caught before; the memory side also keeps its looser key/value rule, and plain notes pass.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => {
  let n = 0;
  return {
    generateEmbedding: async () => { const v = new Float32Array(64); v[n++ % 64] = 1; return v; },
    queueEmbedding: () => undefined, storeEmbedding: async () => undefined, refreshEmbedding: () => undefined,
  };
});
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()), isPrimaryAgent: (id: string) => id === 'main', getPrimaryAgentId: () => 'main',
}));

import { runMigrations } from '../../db/migrations.js';
import { executeTool, toolResultOf } from '../../agent/tools/index.js';
import { scrubFiles } from '../../techniques/scrub.js';

const r = (n: number, c = 'a1'): string => c.repeat(n / c.length);
/** [text, refused as a memory, blanked by an export] */
const SHAPES: Array<[string, boolean, boolean]> = [
  [`aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCY${r(8)}`, true, true],
  [`AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCY${r(8)}`, true, true],
  [`token ghp_${r(24)}`, true, true],
  [`token gho_${r(24)}`, true, true],
  [`token ghs_${r(24)}`, true, true],
  [`stripe sk_live_${r(16)}`, true, true],
  [`shop shpat_${r(16)}`, true, true],
  [`key sk-ant-${r(20)}`, true, true],
  [`key sk-${r(32)}`, true, true],
  [`slack xoxb-${r(20)}`, true, true],
  [`aws AKIA${'B'.repeat(16)}`, true, true],
  [`google AIza${r(36)}`, true, true],
  [`-----BEGIN RSA PRIVATE KEY-----\n${r(20)}\n-----END RSA PRIVATE KEY-----`, true, true],
  [`token hf_${r(30)}`, true, true],
  ['password = correcthorse', true, false],
  ['pwd=Secr3tVal', true, false],
  ['secret_key=abc123def456', true, false],
];
const PLAIN = [
  'The user changed their email password last week.', 'Keeps passwords in 1Password, never in notes.',
  'Wi-Fi password is on the fridge.', 'password login is disabled', 'Password reset link expires in 24 hours.',
  'password: see the password manager', 'Password: rotated quarterly', 'The api key for Stripe lives in the credential store.',
  'secret: Santa visit is a surprise for the kids',
];

const remember = async (content: string): Promise<string> =>
  toolResultOf(await executeTool('main', { id: `tc-${Math.random()}`, name: 'vault_remember', arguments: { content, type: 'fact' } })).content;
const blanked = (text: string): boolean => scrubFiles([{ path: 'notes.md', content: text }]).scrubbed.has('notes.md');

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES ('main', 'Main', 'idle', '{}')").run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a secret shape is caught the same way by memory and export', () => {
  it.each(SHAPES)('%s', async (text, refused, blank) => {
    expect(/looks like it contains a credential/.test(await remember(text))).toBe(refused);
    expect(blanked(text)).toBe(blank);
  });

  it.each(PLAIN)('a plain note is remembered: %s', async (text) => {
    expect(await remember(text)).not.toMatch(/looks like it contains a credential/);
  });
});
