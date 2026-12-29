// The technique list in an agent's instructions keeps to a fixed size and never names only part of the library.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));

import { getAccessGrants } from '../../agent/access/read.js';
import { runMigrations } from '../../db/migrations.js';
import { assembleSystemFromRegistry, buildAssemblyContext } from '../../prompt/registry/assembler.js';

const publish = (from: number, count: number): void => {
  const insert = mockDb.current!.prepare("INSERT INTO techniques (id,name,description,state,directory_path,enabled) VALUES (?,?,?,'published','/example',1)");
  for (let i = from; i < from + count; i++) {
    const n = String(i).padStart(4, '0');
    insert.run(`sorting-the-shed-${n}`, `Sorting the shed ${n}`, 'How the shed is sorted, shelf by shelf, with the labels and the order to work in.');
  }
};
const instructions = (): string => assembleSystemFromRegistry(buildAssemblyContext('primary', 'm')).text;
const list = (): string => {
  const text = instructions();
  const at = text.indexOf('## Available Techniques');
  if (at < 0) return '';
  const end = text.indexOf('\n## ', at + 1);
  return text.slice(at, end < 0 ? undefined : end);
};
const named = (): number => list().match(/^- /gm)?.length ?? 0;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id,name,status,classification,created_by) VALUES ('primary','Primary','idle','sensei','system')").run();
});

describe('the technique list in the instructions', () => {
  it('gives name and description while they fit', () => {
    publish(0, 5);
    expect(named()).toBe(5);
    expect(list()).toContain('shelf by shelf');
    expect(list()).toContain('technique_read(name="<technique-id>")');
  });

  it('gives sixty names without descriptions', () => {
    publish(0, 60);
    expect(named()).toBe(60);
    expect(list()).toContain('- Sorting the shed 0059 (sorting-the-shed-0059)');
    expect(list()).not.toContain('shelf by shelf');
  });

  it('says how to search a thousand, naming none, and stays the same when one more is published', () => {
    publish(0, 1000);
    const before = list();
    expect(named()).toBe(0);
    expect(before).toContain('list_techniques(query=');
    expect(before).toContain('technique_read');
    expect(before.length).toBeLessThan(600);
    publish(1000, 1);
    expect(list()).toBe(before);
  });

  it('names them all to an agent that may read a technique but not search, and never names the search', () => {
    publish(0, 300);
    const grants = structuredClone(getAccessGrants('primary'));
    grants.tools.deny = ['list_techniques'];
    mockDb.current!.prepare("UPDATE agents SET permissions = ? WHERE id = 'primary'").run(JSON.stringify({ grants }));
    expect(named()).toBe(300);
    expect(instructions()).not.toContain('list_techniques');
  });

  it('is not there for an agent with no technique, in any section', () => {
    expect(instructions()).not.toMatch(/## (Available )?Techniques/);
    expect(instructions()).not.toContain('list_techniques` and');
  });

  it('is not there for an agent that may not read a technique', () => {
    publish(0, 5);
    const grants = structuredClone(getAccessGrants('primary'));
    grants.tools.deny = ['technique_read'];
    mockDb.current!.prepare("UPDATE agents SET permissions = ? WHERE id = 'primary'").run(JSON.stringify({ grants }));
    expect(list()).toBe('');
  });
});
