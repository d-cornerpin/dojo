// A strong technique match brings the granted tools its text names into the turn, behind the cached head;
// one scanner reads those names. The real injector, store, session set and partition; faked: the embedding
// search, the agent's integrations and its permitted tool list.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const mockDb = { current: null as Database.Database | null };
const matchScore = vi.hoisted(() => ({ value: 0.9 }));
const connected = vi.hoisted(() => new Set<string>());
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../../memory/vector-search.js', () => ({ vectorSearch: async () => [{ sourceId: 't-forms', similarity: matchScore.value }] }));
vi.mock('../../../../../memory/integration-status-lane.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../memory/integration-status-lane.js')>()),
  usableIntegrationFamilies: async () => connected,
}));
const permittedDefs = vi.hoisted(() => ['file_read', 'pdf_get_info', 'pdf_fill_form', 'gmail_send', 'user_gmail_send']
  .map((name) => ({ name, description: name, parameters: { type: 'object', properties: {} } })));
vi.mock('../../../../tools/surface.js', () => ({ getFilteredTools: () => permittedDefs }));

import { runMigrations } from '../../../../../db/migrations.js';
import { advance, initState } from '../../../state.js';
import { injectTechniqueAndGapHints } from '../technique-hints.js';
import { toolNamesIn } from '../../../../../memory/integration-status-lane.js';
import { getAgentAlwaysLoadedTools, partitionToolsForApiCall } from '../../../../../tools/tool-docs.js';
import { getSessionLoadedTools, resetSessionToolSetsForTests } from '../../../../../tools/tool-session-set.js';
import type { AssemblyContext } from '../../../../../prompt/registry/types.js';
import type { ToolDefinition } from '../../../../tools/types.js';

const AGENT = randomUUID();
let dir = '';

beforeEach(() => {
  matchScore.value = 0.9;
  connected.clear();
  resetSessionToolSetsForTests();
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config, always_loaded_tools) VALUES (?, 'Helper', 'idle', '{}', '[\"file_read\"]')").run(AGENT);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'technique-tools-'));
  fs.writeFileSync(path.join(dir, 'TECHNIQUE.md'), '# Forms\nRead the form with pdf_get_info, fill it with pdf_fill_form, then pdf_merge the pages.\n');
  mockDb.current.prepare("INSERT INTO techniques (id, name, description, state, directory_path, enabled) VALUES ('t-forms', 'Fill a form', 'Fills a PDF form', 'published', ?, 1)").run(dir);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; fs.rmSync(dir, { recursive: true, force: true }); });

async function match(): Promise<unknown[]> {
  const ask = 'Fill in this form for me.';
  const messages = [{ role: 'user', content: ask }];
  const state = advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 });
  await injectTechniqueAndGapHints(state, { agentId: AGENT, personSaid: ask, mctx: {} as AssemblyContext, messages: messages as never });
  return messages;
}
function partition() {
  return partitionToolsForApiCall(AGENT, permittedDefs as unknown as ToolDefinition[], getAgentAlwaysLoadedTools(AGENT));
}
const names = (defs: Array<{ name: string }>) => defs.map((d) => d.name);

describe('a strong technique brings its tools', () => {
  it('lists every tool name a text names, once each, in order of first appearance', () => {
    expect(toolNamesIn('First pdf_get_info, then pdf_fill_form and gmail_send; pdf_get_info again.'))
      .toEqual(['pdf_get_info', 'pdf_fill_form', 'gmail_send']);
  });

  it('brings the owner-account tool the technique names, not the agent\'s own', async () => {
    fs.writeFileSync(path.join(dir, 'TECHNIQUE.md'), '# Send\nSend it with user_gmail_send.\n');
    connected.add('google');
    await match();
    expect(names(partition().sessionExtras)).toEqual(['user_gmail_send']);
  });

  it('a strong match puts the granted tools it names in the session extras, after the head', async () => {
    await match();
    const p = partition();
    expect(names(p.sessionExtras)).toEqual(['pdf_get_info', 'pdf_fill_form']);
    expect(names(p.tools)).toEqual([...names(p.alwaysLoaded), 'pdf_get_info', 'pdf_fill_form']);
  });

  it('a named tool the agent is not granted is in neither the session set nor the partition', async () => {
    await match();
    expect(getSessionLoadedTools(AGENT).has('pdf_merge')).toBe(false);
    expect(names(partition().tools)).not.toContain('pdf_merge');
  });

  it('a technique that is switched off is not offered', async () => {
    mockDb.current!.prepare('UPDATE techniques SET enabled = 0').run();
    expect(await match()).toHaveLength(1);
    expect(getSessionLoadedTools(AGENT).size).toBe(0);
  });

  it('a weak note loads nothing', async () => {
    matchScore.value = 0.5;
    await match();
    expect(getSessionLoadedTools(AGENT).size).toBe(0);
    expect(partition().sessionExtras).toEqual([]);
  });

  it('the head and its order are the same as before the match', async () => {
    const before = names(partition().alwaysLoaded);
    await match();
    expect(names(partition().alwaysLoaded)).toEqual(before);
    expect(before).toEqual(['file_read']);
  });
});
