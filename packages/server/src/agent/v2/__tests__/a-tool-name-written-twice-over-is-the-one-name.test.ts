// A small model that writes a tool's name twice over (`exec.exec`) runs the tool it means, whether the call
// came as a tool call or written as text, and the transcript keeps the one name.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => './helpers/scripted-turn.js');
vi.mock('../../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => (await import(H)).toolsMock(await orig()));
vi.mock('../../runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import(H)).loggerMock());

import { runMigrations } from '../../../db/migrations.js';
import { runV2Turn } from '../loop.js';
import { extractTextToolCalls } from '../../text-tool-fallback.js';
import { AGENT, db, freshDesk, model, toolsRun } from './helpers/scripted-turn.js';

beforeEach(() => { freshDesk(runMigrations); });

describe('a tool name written twice over', () => {
  it('runs the tool it means, and the transcript keeps the one name', async () => {
    model.script.push({ toolCalls: [{ id: 'c1', name: 'exec.exec', arguments: { command: 'ls' } }] }, { content: 'Done.' });
    db().prepare("INSERT INTO messages (id, agent_id, lane, role, content, authorized) VALUES ('m1', ?, 'owner', 'user', 'list the files', 1)").run(AGENT);
    await runV2Turn(AGENT, 0);
    expect(toolsRun).toEqual(['exec']);
    const stored = db().prepare("SELECT content FROM messages WHERE role = 'assistant' AND content LIKE '%tool_use%'").all() as Array<{ content: string }>;
    expect(stored.map((r) => r.content).join()).toContain('"name":"exec"');
    expect(stored.map((r) => r.content).join()).not.toContain('exec.exec');
  });

  it.each([
    '<tool_call>\n<name>exec.exec</name>\n<arguments>{"command":"ls"}</arguments>\n</tool_call>',
    '<|tool_call>call:exec.exec(command="ls")<tool_call|>',
    '```json\n{"name": "exec.exec", "arguments": {"command": "ls"}}\n```',
  ])('is read as a call when written as text: %s', (text) => {
    const read = extractTextToolCalls(text, ['exec']);
    expect(read.toolCalls.map((c) => c.arguments)).toEqual([{ command: 'ls' }]);
    expect(read.cleanText).toBe('');
  });

  it('quoted beside words of the answer it is held like any other quoted call', () => {
    const quoted = (name: string) => extractTextToolCalls(`Write it like this: \`<|tool_call>call:${name}(command="ls")<tool_call|>\``, ['exec']);
    expect(quoted('exec.exec').toolCalls.map((c) => c.id)).toEqual(quoted('exec').toolCalls.map((c) => c.id));
    expect(quoted('exec.exec').cleanText).toBe(quoted('exec').cleanText.replace('exec', 'exec.exec'));
  });

  it('a dotted name that is not one name twice stays a wrong name', () => {
    expect(extractTextToolCalls('<tool_call>\n<name>exec.shell</name>\n<arguments>{}</arguments>\n</tool_call>', ['exec']).toolCalls).toEqual([]);
  });
});
