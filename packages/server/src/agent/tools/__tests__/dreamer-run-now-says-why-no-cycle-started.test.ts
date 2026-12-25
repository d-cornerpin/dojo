// dreamer_run_now names the one reason no cycle started, and only a missing model is an error among these.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { getDb } = await import('../../../db/connection.js');
const { toolResultOf } = await import('../../tool-outcome.js');
const { archiveConversation } = await import('../../../vault/archive-store.js');

const { run } = await scratchDojo('dreamer-run-now');

const askForADream = async () => toolResultOf(await run(MAIN, 'dreamer_run_now', {}));
const archive = (content: string): string => archiveConversation({ agentId: MAIN, messages: [{ role: 'assistant', content }], messageCount: 1, tokenCount: 10, earliestAt: '2026-11-17 09:00:00', latestAt: '2026-11-17 09:00:00' });

describe('dreamer_run_now says why no cycle started', () => {
  it('a missing model is an error that points at the Settings tab', async () => {
    archive('hi');
    const answer = await askForADream();
    expect(answer.isError).toBe(true);
    expect(answer.content).toContain('Settings → Sensei');
    expect(answer.content).not.toContain('config.yaml');
  });

  it('nothing worth keeping is an answer, not an error', async () => {
    getDb().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai-compatible', 'api_key')").run();
    getDb().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
                     VALUES ('m', 'p', 'M', 'm', '["text"]', 200000, 4096, 1)`).run();
    getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('dreaming_model_id', 'm')").run();
    archive('hi');
    const answer = await askForADream();
    expect(answer).toMatchObject({ isError: false });
    expect(answer.content).toContain('Nothing worth keeping');
  });

  it('a Dreamer already at work is said so, not reported as a new start', async () => {
    getDb().prepare("INSERT OR REPLACE INTO agents (id, name, model_id, status, classification, parent_agent, config) VALUES ('dreamer', 'Dreamer', 'm', 'working', 'sensei', ?, '{}')").run(MAIN);
    archive('We need to redesign the onboarding flow so a new user can connect the calendar and the mailbox in the first session. '.repeat(6));
    const answer = await askForADream();
    expect(answer).toMatchObject({ isError: false });
    expect(answer.content).toContain('already running');
  });
});
