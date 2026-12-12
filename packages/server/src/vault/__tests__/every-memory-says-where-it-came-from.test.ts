// Every memory says where it came from: an owner's edit through the dashboard says 'owner', a pin edit does not.

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
// A different vector per call, so the duplicate check never merges two test facts.
vi.mock('../../memory/embeddings.js', () => {
  let n = 0;
  return {
    generateEmbedding: async () => { const v = new Float32Array(8); v[n++ % 8] = 1; return v; },
    queueEmbedding: () => undefined,
    storeEmbedding: async () => undefined,
    refreshEmbedding: () => undefined,
    getEmbeddingStatus: () => ({}),
  };
});

import { freshBoard, call, MAIN } from '../../work/done/__tests__/helpers/decision-world.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { resetReaderPoolForTest } from '../../memory/reader-pool.js';
import { vaultRouter } from '../../gateway/routes/vault.js';
import { createEntry } from '../store.js';
import { pinnedContextSection } from '../retrieval.js';

const put = (id: string, body: unknown): Promise<Response> =>
  vaultRouter.request(`/entries/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) as Promise<Response>;

const storedSource = (id: string): string =>
  (doneDb().prepare('SELECT source FROM vault_entries WHERE id = ?').get(id) as { source: string }).source;

const storedSourceOfAgent = (agentId: string): string =>
  (doneDb().prepare('SELECT source FROM vault_entries WHERE agent_id = ?').get(agentId) as { source: string }).source;

async function seed(content: string): Promise<string> {
  const e = await createEntry({ agentId: 'manual', agentName: 'Dashboard', type: 'fact', content, tags: [], isPinned: false, isPermanent: false });
  return e.id;
}

// Each test gets a fresh database file; the reader worker holds the first one it was told about, so it
// must forget it between tests (as the other search test files do).
beforeEach(() => { freshBoard(); resetReaderPoolForTest(); });

describe('every memory says where it came from', () => {
  it('a content edit through the dashboard says the owner made it', async () => {
    const id = await seed('the blue binder holds the spare key');
    const res = await put(id, { content: 'the red binder holds the spare key' });
    expect(res.status).toBe(200);
    expect(storedSource(id)).toBe('owner');
  });

  it('a pin-only edit leaves the source as it was', async () => {
    const id = await seed('the blue binder holds the spare key');
    const before = storedSource(id);
    const res = await put(id, { pin: true });
    expect(res.status).toBe(200);
    expect(storedSource(id)).toBe(before);
  });

  it('a memory the Dreamer saves says it came from the nightly review', async () => {
    doneDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run('dreamer_agent_id', 'courier');
    clearPlatformConfigCache();
    const res = await call('courier', 'vault_remember', { content: 'the shed holds the winter tyres', type: 'fact' });
    expect(res.isError).toBe(false);
    expect(storedSourceOfAgent('courier')).toBe('dreamer');
  });

  it('a memory an ordinary agent saves says it came from an agent', async () => {
    const res = await call(MAIN, 'vault_remember', { content: 'the loft holds the decorations', type: 'fact' });
    expect(res.isError).toBe(false);
    expect(storedSourceOfAgent(MAIN)).toBe('agent');
  });

  it('an agent\'s rewrite of an owner-edited memory says it came from an agent again', async () => {
    const id = await seed('the blue binder holds the spare key');
    const edited = await put(id, { content: 'the red binder holds the spare key' });
    expect(edited.status).toBe(200);
    expect(storedSource(id)).toBe('owner');
    const res = await call(MAIN, 'vault_update', { entry_id: id, new_content: 'the green binder holds the spare key', reason: 'the binder moved' });
    expect(res.isError).toBe(false);
    expect(storedSource(id)).toBe('agent');
  });

  it('a pinned Dreamer entry says where it came from in the pinned section', async () => {
    doneDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run('dreamer_agent_id', 'courier');
    clearPlatformConfigCache();
    const res = await call('courier', 'vault_remember', { content: 'the shed holds the winter tyres', type: 'fact', pin: true });
    expect(res.isError).toBe(false);
    const { section } = pinnedContextSection('courier');
    expect(section).toContain('[pinned, ');
    expect(section).toContain('from the nightly review');
  });

  it('an exact vault_search says where a Dreamer entry came from', async () => {
    doneDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run('dreamer_agent_id', 'courier');
    clearPlatformConfigCache();
    const res = await call('courier', 'vault_remember', { content: 'the shed holds the winter tyres', type: 'fact' });
    expect(res.isError).toBe(false);
    const found = await call(MAIN, 'vault_search', { query: 'winter tyres', mode: 'exact' });
    expect(found.isError).toBe(false);
    expect(found.content).toContain('[fact, from the nightly review]');
  });

  it("an 'agent' entry and an 'extraction' entry render with no source words in both places", async () => {
    const mk = (source: string, content: string) =>
      createEntry({ agentId: MAIN, agentName: 'Steward', type: 'fact', content, tags: [], isPinned: true, isPermanent: false, source });
    await mk('agent', 'the loft holds the decorations');
    await mk('extraction', 'the porch holds the boots');
    const { section } = pinnedContextSection(MAIN);
    expect(section).toContain('[pinned, ');
    expect(section).not.toContain(', from');
    const found = await call(MAIN, 'vault_search', { query: 'boots', mode: 'exact' });
    expect(found.isError).toBe(false);
    expect(found.content).toContain('[fact]');
    expect(found.content).not.toContain('[fact,');
  });
});