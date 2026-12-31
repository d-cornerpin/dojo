// A page or a folder a helper publishes carries only files that helper may open; the main agent's is not limited.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../services/tunnel.js', () => ({ getTunnelStatus: () => ({ status: 'inactive', url: null }), outsideBase: () => null }));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()), isPrimaryAgent: (id: string) => id === 'main', getPrimaryAgentId: () => 'main',
}));

import { runMigrations } from '../../db/migrations.js';
import { executeTool, toolResultOf } from '../tools/index.js';
import { OUT_DIR } from '../../services/public-share.js';

const work = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'helper-page-'));
const site = path.join(work, 'site');
const letter = path.join(work, 'documents', 'letter.txt');
const page = path.join(site, 'page.html');
const trip = path.join(work, 'trip');
const diary = path.join(trip, 'private', 'diary.txt');
fs.mkdirSync(site);
fs.mkdirSync(path.dirname(letter));
fs.writeFileSync(path.join(site, 'chart.png'), 'CHART');
fs.writeFileSync(letter, 'PRIVATE LETTER');
fs.mkdirSync(path.dirname(diary), { recursive: true });
fs.writeFileSync(path.join(trip, 'index.html'), 'TRIP');
fs.writeFileSync(diary, 'PRIVATE DIARY');
fs.writeFileSync(page, `<img src="chart.png"><a href="${letter}">the letter</a>`);

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  const add = mockDb.current.prepare("INSERT INTO agents (id, name, status, config, permissions) VALUES (?, ?, 'idle', '{}', ?)");
  add.run('main', 'Main', '{}');
  add.run('helper', 'Helper', JSON.stringify({ file_read: [`${site}/**`, trip, `${trip}/*`] }));
});

const share = async (agentId: string, source = page) =>
  toolResultOf(await executeTool(agentId, { id: `tc-${agentId}`, name: 'share_publicly', arguments: { source_path: source } }));

/** What stands in the published folder the answered URL points into. */
const published = (content: string): string[] => {
  const slug = /\/share\/([^/]+)\//.exec(content)![1];
  const dir = path.join(OUT_DIR, slug);
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort();
};

describe('a page a helper shares', () => {
  it('leaves out, with a note, a file the helper may not open', async () => {
    const r = await share('helper');
    expect(r.isError, r.content).toBeFalsy();
    expect(published(r.content)).toEqual(['chart.png', 'page.html']);
    expect(r.content).toContain(`Skipped asset you may not open: ${letter}`);
  });

  it('carries it when the main agent shares the same page', async () => {
    const r = await share('main');
    expect(published(r.content)).toEqual(['chart.png', 'letter.txt', 'page.html']);
  });
});

describe('a folder a helper shares', () => {
  it('leaves out, with a note, a file in it the helper may not open', async () => {
    const r = await share('helper', trip);
    expect(r.isError, r.content).toBeFalsy();
    expect(published(r.content)).toEqual(['index.html']);
    expect(r.content).toContain(`Left out, you may not open them:\n  - ${diary}`);
  });

  it('carries every file when the main agent shares the same folder', async () => {
    const r = await share('main', trip);
    expect(published(r.content)).toEqual(['diary.txt', 'index.html']);
    expect(r.content).not.toContain('Left out');
  });
});
