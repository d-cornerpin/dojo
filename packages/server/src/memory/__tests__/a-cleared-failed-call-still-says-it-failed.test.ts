import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { Message } from '@dojo/shared';

const mockDb = { current: null as Database.Database | null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

import { stubOldToolResults, V2_STUB_AFTER_TURNS } from '../assembler.js';
import { buildOpenAIMessages } from '../../agent/model.js';
import { contractForModel } from '../../agent/model-contract.js';

const CURRENT_TURN = V2_STUB_AFTER_TURNS + 20;
const OLD_TURN = CURRENT_TURN - V2_STUB_AFTER_TURNS - 5;

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE agents (id TEXT PRIMARY KEY, config TEXT);`);
  db.prepare('INSERT INTO agents (id, config) VALUES (?, ?)').run(
    'primary', JSON.stringify({ toolResultsStubbedBeforeTurn: CURRENT_TURN - V2_STUB_AFTER_TURNS }),
  );
  mockDb.current = db;
});

function toolMsg(id: string, turnNumber: number | null, content: string): Message {
  return {
    id,
    agentId: 'primary',
    role: 'tool',
    content,
    tokenCount: null,
    modelId: null,
    cost: null,
    latencyMs: null,
    createdAt: new Date().toISOString(),
    turnNumber,
  };
}

function blocksWith(flag: Record<string, unknown>): string {
  return JSON.stringify([{ type: 'tool_result', tool_use_id: 'tu_old', content: 'a'.repeat(300), ...flag }]);
}

function stubbedNote(flag: Record<string, unknown>): string {
  const out = stubOldToolResults([toolMsg('m', OLD_TURN, blocksWith(flag))], 'primary');
  return JSON.parse(out[0].content)[0].content as string;
}

describe('a cleared old tool result says whether the call failed', () => {
  it('names the failure when the block has is_error true', () => {
    expect(stubbedNote({ is_error: true })).toContain(', the call failed, cleared from context');
  });

  it('keeps the note unchanged for a call that worked', () => {
    expect(stubbedNote({ is_error: false })).toBe(stubbedNote({}));
    expect(stubbedNote({ is_error: false })).not.toContain('the call failed');
  });

  it('says nothing about failure for an old row without the flag', () => {
    expect(stubbedNote({})).not.toContain('the call failed');
  });

  it('reaches an OpenAI-style model in the tool message', async () => {
    const out = stubOldToolResults([toolMsg('m', OLD_TURN, blocksWith({ is_error: true }))], 'primary');
    const blocks = JSON.parse(out[0].content);
    const msgs = [
      { role: 'assistant' as const, content: [{ type: 'tool_use' as const, id: 'tu_old', name: 'x', input: {} }] },
      { role: 'user' as const, content: blocks },
    ];
    const built = await buildOpenAIMessages('S', msgs, 'primary', contractForModel({}));
    const tool = built.find(m => m.role === 'tool') as { content: string };
    expect(tool.content).toContain('the call failed');
  });
});
