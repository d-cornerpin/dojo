// The person's pictures and PDFs reach the model with the message they came with, found by the stored row and never
// by its text. Every case goes through the real assembly (`assembleContext`), then the step that adds the files.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { assembleContext } from '../../memory/assembler.js';
import { openTurnContext, endTurnContext } from '../turn-context.js';
import { recoveryRunStreak } from '../shared-state.js';
import { buildNativeOllamaMessages, buildOpenAIMessages } from '../model.js';
import { contractForModel } from '../model-contract.js';
import { injectAttachmentBlocks } from '../v2/steps/assemble/attachments.js';

const AGENT = 'primary';
const NO_CAPTION = '[SOURCE: IMESSAGE FROM the owner]\n(attached without a caption)';

let fresh: Buffer | null = null;
let dir: string;
let n = 0;
beforeEach(() => {
  if (!fresh) {
    mockDb.current = new Database(':memory:');
    runMigrations();
    fresh = mockDb.current.serialize();
  }
  mockDb.current = new Database(fresh);
  mockDb.current.exec(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key');
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'M', 'm-1', '["tools","vision"]', 200000, 1);
    INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei');
    INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at) VALUES ('conv-dash', 'primary', 'dashboard', NULL, 'owner', datetime('now'));`);
  dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'inject-att-'));
  n = 0;
});
afterEach(() => {
  endTurnContext(AGENT);
  recoveryRunStreak.clear();
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(dir, { recursive: true, force: true });
});

function say(role: 'user' | 'assistant' | 'tool', content: string | object[], file?: string): string {
  const id = `r-${++n}`;
  insertMessage({
    id, agentId: AGENT, role, turnNumber: 1, channel: 'dashboard', senderId: 'owner', conversationId: 'conv-dash',
    content: typeof content === 'string' ? content : JSON.stringify(content),
    ...(role === 'user' ? { inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }) } : {}),
  });
  if (file) {
    const at = path.join(dir, file);
    fs.writeFileSync(at, `bytes of ${file}`);
    const category = file.endsWith('.pdf') ? 'pdf' : 'image';
    mockDb.current!.prepare('UPDATE messages SET attachments = ? WHERE id = ?').run(JSON.stringify([
      { fileId: file, filename: file, mimeType: category === 'pdf' ? 'application/pdf' : 'image/png', size: 20, path: at, category },
    ]), id);
  }
  return id;
}

type Block = { type: string; text?: string; source?: { data: string } };
type Msg = { role: string; content: string | Block[] };
async function view(): Promise<Msg[]> {
  const { messages } = await assembleContext(AGENT, 'm');
  await injectAttachmentBlocks(messages, AGENT);
  return messages as unknown as Msg[];
}
const filesIn = (m: Msg): string[] => (typeof m.content === 'string' ? [] : m.content)
  .filter((b) => b.type === 'image' || b.type === 'document')
  .map((b) => Buffer.from(b.source!.data, 'base64').toString().replace('bytes of ', ''));
const shown = (ms: Msg[]): string[] => ms.flatMap(filesIn);

describe('a file reaches the model with the message it came with', () => {
  it('a photo followed by the question in its own message is shown', async () => {
    say('user', NO_CAPTION, 'a.png');
    say('user', 'what is this?');
    expect(shown(await view())).toEqual(['a.png']);
  });

  it('two photos in a row are both shown', async () => {
    say('user', NO_CAPTION, 'a.png');
    say('user', NO_CAPTION, 'b.png');
    expect(shown(await view())).toEqual(['a.png', 'b.png']);
  });

  it('a second file with the same words, hours later, brings its own file and not the first', async () => {
    say('user', NO_CAPTION, 'a.pdf');
    say('assistant', 'That is the lease.');
    say('user', NO_CAPTION, 'b.pdf');
    expect(shown(await view())).toEqual(['b.pdf']);
  });

  it('a photo sent while the agent worked reaches every kind of model on the turn that serves it, though it follows a tool result', async () => {
    say('user', 'check the calendar');
    say('assistant', [{ type: 'tool_use', id: 't1', name: 'calendar_agenda', input: {} }]);
    say('tool', [{ type: 'tool_result', tool_use_id: 't1', content: 'nothing today' }]);
    const photo = say('user', NO_CAPTION, 'a.png');
    say('assistant', 'Your calendar is free.');
    const turn = openTurnContext(AGENT);
    turn.root = { kind: 'ask', id: 'ask-2', sourceMessageId: photo };
    const ms = await view();
    expect(shown(ms)).toEqual(['a.png']);
    const picture = Buffer.from('bytes of a.png').toString('base64');
    expect(JSON.stringify(await buildOpenAIMessages('S', ms as never, AGENT, contractForModel({})))).toContain(picture);
    expect(JSON.stringify(await buildNativeOllamaMessages('S', ms as never, AGENT))).toContain(picture);
  });

  it('the photo stays through the turn\'s own tool calls', async () => {
    say('user', 'what is in this picture?', 'a.png');
    say('assistant', [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 't1', name: 'vault_search', input: {} }]);
    say('tool', [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]);
    expect(shown(await view())).toEqual(['a.png']);
  });

  it('no message keeps the row ids once the files are added', async () => {
    say('user', 'look', 'a.png');
    expect(JSON.stringify(await view())).not.toContain('attachmentRows');
  });

  it('after the model refused the pictures, a note stands in their place', async () => {
    say('user', 'look', 'a.png');
    recoveryRunStreak.set(AGENT, { kind: 'image_too_many', inputsFingerprint: 'x', count: 1 });
    const ms = await view();
    expect(shown(ms)).toEqual([]);
    expect(JSON.stringify(ms)).toContain('was refused by the model');
  });
});
