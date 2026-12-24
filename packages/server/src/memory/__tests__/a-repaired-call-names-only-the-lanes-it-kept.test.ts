// A call repaired at the provider boundary drops lanes; its scaffolding note must then name only what is left.
import { describe, it, expect, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { assembleContext } from '../assembler.js';
import { updateBriefing } from '../briefing.js';
import { createLeafSummary } from '../dag.js';
import { repairAssembly, validateAssembly, type ValidatedMessage } from '../assembly-validation.js';
import { renderScaffoldingAck } from '../lanes.js';
import { tagMessageLane, collectMessageLaneIds, messageLaneOf } from '../message-lane-tag.js';

const user = (c: string): ValidatedMessage => ({ role: 'user', content: c });
const asst = (c: string): ValidatedMessage => ({ role: 'assistant', content: c });

function assembly(withSummaries: boolean): ValidatedMessage[] {
  const lanes = withSummaries ? ['lane.briefing', 'lane.summaries'] : ['lane.briefing'];
  return [
    user('an opening no lane owns'),
    tagMessageLane(user('briefing '.repeat(2_000)), 'lane.briefing'),
    ...(withSummaries ? [tagMessageLane(user('an earlier summary'), 'lane.summaries')] : []),
    tagMessageLane(asst(renderScaffoldingAck(lanes)!), 'lane.scaffolding-ack'),
    tagMessageLane(user('the live question'), 'lane.fresh-tail'),
  ];
}

const repair = (messages: ValidatedMessage[]) =>
  repairAssembly(messages, { budgetTokens: 500, laneIds: collectMessageLaneIds(messages) });

describe('a repaired call names only the lanes it kept', () => {
  it('rewrites the note without the dropped briefing, keeping its lane', () => {
    const r = repair(assembly(true));
    expect(r.droppedLaneIds).toEqual(['lane.briefing']);
    const ack = r.messages.find((m) => messageLaneOf(m) === 'lane.scaffolding-ack');
    expect(ack?.content).toBe(renderScaffoldingAck(['lane.summaries', 'lane.fresh-tail']));
    expect(String(ack?.content)).not.toContain('briefing');
    expect(r.after.ok).toBe(true);
  });

  it('removes the note when no section it names is left', () => {
    const r = repair(assembly(false));
    expect(r.droppedLaneIds).toEqual(['lane.briefing']);
    expect(r.messages.some((m) => messageLaneOf(m) === 'lane.scaffolding-ack')).toBe(false);
    expect(r.messages.map((m) => m.content)).toEqual(['an opening no lane owns', 'the live question']);
  });

  afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

  it('an assembled call over the budget loses its briefing and keeps the summary and its oldest live call', async () => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    mockDb.current.exec(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key');
      INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1);
      INSERT INTO agents (id, name, model_id, status, config) VALUES ('a', 'A', 'm', 'idle', '{}');`);
    const row = (id: string, role: 'user' | 'assistant' | 'tool', content: string | object[]): void => {
      insertMessage({ id, agentId: 'a', role, content: typeof content === 'string' ? content : JSON.stringify(content) });
    };
    updateBriefing('a', 'briefing '.repeat(500));
    row('old', 'user', 'what did we decide?');
    createLeafSummary('a', 'the garden wall is to be blue', 8, ['old'], '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z');
    row('call', 'assistant', [{ type: 'tool_use', id: 't1', name: 'file_read', input: { path: '/x' } }]);
    row('result', 'tool', [{ type: 'tool_result', tool_use_id: 't1', content: 'the oldest live result' }]);
    row('ask', 'user', 'the live question');

    const messages = (await assembleContext('a', 'm')).messages as ValidatedMessage[];
    const laneIds = collectMessageLaneIds(messages);
    const { tokenTotal } = validateAssembly(messages, { budgetTokens: 1_000_000, laneIds });
    const r = repairAssembly(messages, { budgetTokens: tokenTotal - 300, laneIds });
    expect(r.droppedLaneIds).toEqual(['lane.briefing']);
    const left = JSON.stringify(r.messages);
    expect(left).not.toContain('briefing briefing');
    for (const kept of ['the garden wall is to be blue', 'tool_use', 'the oldest live result', 'the live question']) expect(left).toContain(kept);
  });
});
