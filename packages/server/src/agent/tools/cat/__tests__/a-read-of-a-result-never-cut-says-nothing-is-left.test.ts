// A result too short to be cut has no kept copy: it lives on its `tool` row, and the call that
// produced it showed all of it in its own answer. Its read ended with "[Lines 1-1 of 1; end of
// result.]", which never said that, so a weak model read the same one-line result again. The read
// now ends with that fact, in brackets. A page of a KEPT (cut) result says nothing of the kind.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const AGENT = 'agent-read-shown';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'read-shown-whole-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../../../db/connection.js');
const migrations = await import('../../../../db/migrations.js');
const { executeTool, toolResultOf } = await import('../../index.js');
const { insertToolRowKeepingWhole } = await import('../../../../memory/kept-results.js');

const LEDGER = Array.from({ length: 200 }, (_, i) => `row ${i + 1} of the ledger is calm`).join('\n');

beforeAll(() => {
  migrations.runMigrations();
  connection.getDb().prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, ?, 'idle', '{}', 'sensei')").run(AGENT, AGENT);
  // The product's own write paths: a shown whole lives on its row alone; a cut one keeps its whole beside the row.
  insertToolRowKeepingWhole(
    { id: 'm-refusal', agentId: AGENT, role: 'tool', content: JSON.stringify([{ type: 'tool_result', tool_use_id: 'call-refusal', content: 'The shed key hangs in the porch.' }]) },
    [],
  );
  insertToolRowKeepingWhole(
    { id: 'm-ledger', agentId: AGENT, role: 'tool', content: '[the view holds only the start and end]' },
    [{ toolUseId: 'call-ledger', toolName: 'exec', content: LEDGER }],
  );
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

async function read(callId: string, args: Record<string, unknown>): Promise<string> {
  return toolResultOf(await executeTool(AGENT, { id: callId, name: 'tool_result_read', arguments: args })).content;
}

describe('a read of a result', () => {
  it('that was never cut returns its text and says the call already showed the whole of it', async () => {
    const page = await read('r1', { id: 'call-refusal' });
    expect(page).toContain('The shed key hangs in the porch.');
    expect(page.split('\n').at(-1)).toBe('[Call call-refusal already showed this whole result in its own answer; it was never cut, so there is nothing more in it to read.]');
  });

  it('of a kept result that was cut says nothing of the kind on a middle page, the last page or a search', async () => {
    const middle = await read('r2', { id: 'call-ledger', from_line: 50, to_line: 60 });
    expect(middle).toContain('row 55 of the ledger');
    expect(middle).not.toContain('already showed this whole result');
    const last = await read('r3', { id: 'call-ledger', from_line: 196 });
    expect(last).toContain('row 200 of the ledger');
    expect(last).toContain('end of result.');
    expect(last).not.toContain('already showed this whole result');
    const found = await read('r4', { id: 'call-ledger', search: 'row 137 of the ledger' });
    expect(found).toContain('row 137 of the ledger');
    expect(found).not.toContain('already showed this whole result');
  });
});
