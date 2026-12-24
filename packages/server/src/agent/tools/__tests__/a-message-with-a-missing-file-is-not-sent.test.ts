// send_to_agent checks its files before it sends: a file that is missing or is a folder stops the send with its name,
// so the sender corrects the path instead of believing that the file arrived.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('../../__tests__/helpers/agent-requests.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../../db/migrations.js';
import { homeDir } from '../../../home.js';
import { runWithToolCallId } from '../../turn-state.js';
import { attachCallCapability, mintCallCapability } from '../../effects/capability.js';
import { grantsForCall } from '../../effects/scopes.js';
import { effectsFor } from '../registry.js';
import { agentsHandlers } from '../cat/agents.js';
import { freshAgentsDb, testDb, ASKER, HELPER } from '../../__tests__/helpers/agent-requests.js';

const send = (files: string[]) => runWithToolCallId(HELPER, 'c-1', async () => {
  const args = { agent: ASKER, intent: 'DELIVERABLE', payload: 'the report', attach_paths: files };
  attachCallCapability(mintCallCapability({ agentId: HELPER, tool: 'send_to_agent', callId: 'c-1', grants: grantsForCall(HELPER, effectsFor('send_to_agent'), args) }));
  return agentsHandlers['send_to_agent']!({ agentId: HELPER, args } as never);
});
const stored = (): Array<{ attachments: string | null }> => testDb().prepare('SELECT attachments FROM messages WHERE agent_id = ?').all(ASKER) as never;

let dir = '';
beforeEach(() => { freshAgentsDb(runMigrations); dir = fs.mkdtempSync(path.join(homeDir(), 'a2a-missing-')); });

describe('a message with a missing file is not sent', () => {
  it('names the missing file or the folder, and sends nothing', async () => {
    const good = path.join(dir, 'report.txt');
    fs.writeFileSync(good, 'the figure is 42');
    for (const bad of [path.join(dir, 'gone.pdf'), dir]) {
      const out = await send([good, bad]);
      expect(out.isError).toBe(true);
      expect(out.content).toContain(bad);
      expect(stored()).toEqual([]);
    }
    expect((await send([good])).isError).toBe(false);
    expect(stored()[0].attachments).toContain('report.txt');
  });
});
