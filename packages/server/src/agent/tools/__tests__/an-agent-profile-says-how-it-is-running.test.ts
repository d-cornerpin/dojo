// "Why does my agent seem worse?": how full the agent's window is, kept where the gate measures it.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { scratchDojo, MAIN, HELPER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const MODEL = 'm1';
const WINDOW = 128_000;

const { text } = await scratchDojo('agent-profile', {});

const connection = await import('../../../db/connection.js');
const { windowPercent, windowPercentShown } = await import('../../v2/steps/pre-call-gates/context-gates.js');
const { condenseForTheDialedModel } = await import('../../v2/steps/pre-call-gates/context-gates.js');
const { estimateAssembledTokens } = await import('../../../memory/compaction.js');
const { insertMessage } = await import('../../../memory/message-store.js');
const { getModelThinking } = await import('../../model.js');

beforeAll(() => {
  const db = connection.getDb();
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p1', 'P', 'anthropic', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled, thinking_level)
              VALUES (?, 'p1', 'M', ?, '["tools","thinking"]', ?, 1, 'low')`).run(MODEL, MODEL, WINDOW);
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled, thinking_level)
              VALUES ('m-nocap', 'p1', 'NoCap', 'm-nocap', '["tools"]', ?, 1, 'low')`).run(WINDOW);
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled, thinking_enabled, thinking_level)
              VALUES ('m-off', 'p1', 'Off', 'm-off', '["tools"]', ?, 1, 0, 'low')`).run(WINDOW);
  db.prepare('UPDATE agents SET model_id = ? WHERE id = ?').run(MODEL, MAIN);
  insertMessage({ id: 'ask-1', agentId: MAIN, role: 'user', content: 'You seem dumber today.' });
  insertMessage({ id: 'ack-1', agentId: MAIN, role: 'assistant', content: 'Let me check what changed.' });
  db.prepare("UPDATE agents SET model_id = 'auto' WHERE id = ?").run(HELPER);
  const addFailedTurn = db.prepare(`INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered)
                                     VALUES (?, ?, datetime('now', '-2 hours'), datetime('now'), 'provider_error', 0)`);
  for (const n of [1, 2, 3]) addFailedTurn.run(MAIN, n);
  db.prepare(`INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered)
              VALUES (?, 5, datetime('now', '-2 hours'), datetime('now'), 'iteration_cap', 0)`).run(MAIN);   // a checkpoint, no failure
  db.prepare(`INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered)
              VALUES (?, ?, datetime('now', '-3 days'), datetime('now', '-2 days'), 'provider_error', 0)`).run(MAIN, 4);
});

describe('the agent profile says how it is running: how full the window is', () => {
  it('shows nothing before the gate has measured', () => {
    expect(windowPercentShown(MAIN)).toBeNull();
  });

  it('the gate records how full the window was, between 1 and 96', async () => {
    await condenseForTheDialedModel({ agentId: MAIN, dialedModelId: MODEL, contextWindow: WINDOW, writerModelId: MODEL, measureOnly: true });
    const shown = windowPercentShown(MAIN);
    expect(shown).not.toBeNull();
    expect(shown).toBe(windowPercent(await estimateAssembledTokens(MAIN, WINDOW, MODEL), WINDOW));
    expect(shown!).toBeGreaterThanOrEqual(1);
    expect(shown!).toBeLessThanOrEqual(96);
  });
});

describe('the agent profile says how it is running: whether thinking is on', () => {
  it('names the model\'s thinking on/off and level, null for an unknown id', () => {
    expect(getModelThinking(MODEL)).toEqual({ enabled: true, level: 'low' });
    expect(getModelThinking('m-off')).toEqual({ enabled: false, level: 'low' });
    expect(getModelThinking('m-nocap')).toEqual({ enabled: false, level: 'low' });
    expect(getModelThinking('no-such-model')).toBeNull();
  });
});

describe('the agent profile says how it is running: the four lines', () => {
  it('names the model and its memory window, the thinking, and the failed turns of the last 24 hours', async () => {
    const content = await text(MAIN, 'get_agent_profile', { agent_id: MAIN });
    expect(content).toContain('── How it is running ──');
    expect(content).toContain('memory window about 128K tokens');
    expect(content).toContain('Thinking: on, level low');
    expect(content).toContain('Failed turns, last 24 hours: 3 (3 provider errors, 0 stopped mid-answer, 0 repeated the same call)');
  });

  it('the window line reads "not measured" for an agent the gate has never measured, and the share once it has', async () => {
    const helper = await text(MAIN, 'get_agent_profile', { agent_id: HELPER });
    expect(helper).toContain('Window in use: not measured since the Dojo started');
    expect(helper).toContain('Model: auto-routed');
    expect(helper).not.toContain('memory window about');
    const main = await text(MAIN, 'get_agent_profile', { agent_id: MAIN });
    expect(main).toContain(`Window in use: about ${windowPercentShown(MAIN)}%`);
  });
});
