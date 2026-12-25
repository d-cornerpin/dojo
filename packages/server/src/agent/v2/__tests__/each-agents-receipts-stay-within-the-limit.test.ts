// Diagnostic receipts are capped per agent, so one agent's writes must not stand in for another's sweep.

import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('../../../home.js', () => ({ homeDir: () => home.dir }));
vi.mock('../../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ get: () => undefined, all: () => [] }) }) }));
vi.mock('../../tools/surface.js', () => ({ getFilteredTools: () => [] }));
vi.mock('../../../tools/tool-docs.js', () => ({ filterToolsForApiCall: () => [], getAgentAlwaysLoadedTools: () => [] }));

import { writeContextReceipt } from '../receipt.js';

afterEach(() => {
  delete process.env.DOJO_RECEIPT_MODE;
  fs.rmSync(home.dir, { recursive: true, force: true });
});

describe('context receipts', () => {
  it('two agents writing in turn are each kept at 200 files', async () => {
    home.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipts-'));
    process.env.DOJO_RECEIPT_MODE = 'meta';
    const dirOf = (agent: string) => path.join(home.dir, '.dojo', 'receipts', agent);
    const names = (agent: string) => fs.readdirSync(dirOf(agent)).filter((f) => f.endsWith('.json'));
    for (const agent of ['one', 'two']) {
      fs.mkdirSync(dirOf(agent), { recursive: true });
      for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(dirOf(agent), `1000-t0-i${i}.json`), '{}');
    }
    for (let i = 0; i < 21; i++) {
      for (const agent of ['one', 'two']) {
        writeContextReceipt({ agentId: agent, modelId: 'm', turnNumber: 1, loopCount: i, systemPrompt: 's', messages: [] });
        await vi.waitFor(() => expect(names(agent).some((f) => f.endsWith(`-t1-i${i}.json`))).toBe(true));
      }
    }
    await vi.waitFor(() => expect([names('one').length, names('two').length]).toEqual([200, 200]));
  });
});
