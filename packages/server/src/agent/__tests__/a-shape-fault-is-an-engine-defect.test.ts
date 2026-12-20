// An assembly shape fault is an engine defect, never "you called a tool that does not exist". The
// error has a TYPE (`AssemblyValidationError`), so recovery branches on it before any text rule.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../home.js', async () => (await import('./helpers/recovery-door.js')).homeMock('dojo-t192-shape'));
vi.mock('../../db/connection.js', async () => (await import('./helpers/recovery-door.js')).connectionMock('dojo-t192-shape'));
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/recovery-door.js')).wsMock());
vi.mock('../../agent/runtime.js', async () => (await import('./helpers/recovery-door.js')).runtimeMock());
vi.mock('../../agent/a2a-transport.js', async () => (await import('./helpers/recovery-door.js')).a2aTransportMock());
// This suite never runs a program and never looks at one: the child process is a blank, not a recorder.
vi.mock('node:child_process', async (importOriginal) => {
  const orig = await importOriginal<typeof import('node:child_process')>();
  const record = (): string => '';
  return { ...orig, default: { ...orig, execSync: record, execFileSync: record }, execSync: record, execFileSync: record };
});
vi.mock('../../services/imessage-run.js', async (orig) => (await import('./helpers/recovery-door.js')).imessageRunMock(await orig()));

import { db, openRecoveryDb, closeRecoveryDb } from './helpers/recovery-door.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });
import { recoverFromError } from '../v2/recovery.js';
import { initState } from '../v2/state.js';
import { AgentError, clearErrors } from '../errors.js';
import { classifyProviderError } from '../provider-error.js';
import { repairAssembly, AssemblyValidationError } from '../../memory/assembly-validation.js';

beforeEach(async () => {
  await openRecoveryDb('dojo-t192-shape');
  db().prepare("INSERT INTO agents (id, name, status, model_id) VALUES ('helper', 'Helper', 'working', 'm-a')").run();
});

afterEach(() => {
  clearErrors('helper');
  closeRecoveryDb();
});

/** The validator's own error for a real shape fault: an array whose last message is the assistant's. */
function realShapeFault(): AssemblyValidationError {
  try {
    repairAssembly(
      [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi there' },
      ],
      { budgetTokens: 100_000, laneIds: [null, null], agentId: 'helper' },
    );
  } catch (e) {
    if (e instanceof AssemblyValidationError) return e;
    throw e;
  }
  throw new Error('the validator did not refuse a shape-faulty array; the witness is gone');
}

async function recover(error: unknown, turnNumber = 1): Promise<void> {
  db().prepare("UPDATE agents SET status = 'working' WHERE id = 'helper'").run();
  const state = initState({
    agentId: 'helper', contextWindow: 128_000, isAutoRouted: false, configuredModelId: 'm-a',
    turnNumber, triggeredByIMessage: false, triggeredByA2AReplyIntent: null,
    lastUserMessageContent: 'please look at the file', lastUserMessageId: null, inboundChannel: null, inboundContext: null,
  });
  await recoverFromError(state, error, { isUserFacingTurn: true });
}

const systemNotes = (): string[] => (db().prepare(
  "SELECT content FROM messages WHERE agent_id = 'helper' AND (role = 'system' OR origin_intent = 'agent_notice') ORDER BY rowid",
).all() as Array<{ content: string }>).map((r) => r.content);
const agent = (): { status: string; last_error: string | null } =>
  db().prepare("SELECT status, last_error FROM agents WHERE id = 'helper'").get() as { status: string; last_error: string | null };

const NOT_A_TOOL_NOTE = /tool call referenced|isn't a registered tool|tool that doesn't exist/;

describe('t192 D5: a shape fault is the engine\'s defect, not a bad tool call', () => {
  it('the witness text is a real shape fault (precondition)', () => {
    const e = realShapeFault();
    expect(e.message).toContain('SHAPE violation');
    expect(e.message.toLowerCase()).toContain('tool');
    expect(e.message.toLowerCase()).toContain('unknown');
  });

  it('the agent is never told it called a tool that does not exist; the injury path runs instead', async () => {
    await recover(realShapeFault());
    expect(systemNotes().filter((n) => NOT_A_TOOL_NOTE.test(n))).toEqual([]);
    // The Healer path: the agent is locked to error with the defect's own words as the record.
    expect(agent().status).toBe('error');
    expect(agent().last_error).toContain('SHAPE violation');
  });

  it('the same fault wrapped as the auto-router wraps errors (cause chain) is still the type, not the text', async () => {
    const inner = realShapeFault();
    await recover(new Error(`No model this agent could fall back to can hold this agent's tools: ${inner.message}`, { cause: inner }));
    expect(systemNotes().filter((n) => NOT_A_TOOL_NOTE.test(n))).toEqual([]);
    expect(agent().status).toBe('error');
  });

  it('repeating on the same inputs never writes a "we tried N times" strike note either', async () => {
    for (let i = 1; i <= 4; i++) await recover(realShapeFault(), i);
    expect(systemNotes().filter((n) => NOT_A_TOOL_NOTE.test(n) || /We have tried this recovery/.test(n))).toEqual([]);
  });

  it('a genuine provider 400 about an unknown tool is still recovered as tool_name_unknown (the text rule stays for provider words)', async () => {
    const words = 'API error 400: tool "frobnicate" not found';
    await recover(new AgentError(words, 'helper', { code: 'MODEL_CALL_FAILED', provider: classifyProviderError(new Error(words)) }));
    expect(systemNotes().filter((n) => NOT_A_TOOL_NOTE.test(n) || /frobnicate/.test(n)).length).toBeGreaterThan(0);
    expect(agent().status).not.toBe('error');
  });
});
