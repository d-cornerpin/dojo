// A technique imported from outside the Dojo stays marked as imported on its own row, until it is published
// an agent that reads it sees its text fenced as outside text, and only the owner's yes publishes it.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  return { db: null as unknown, home: fsx.mkdtempSync(px.join(osx.tmpdir(), 'tech-imported-')) as string };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../home.js', () => ({ homeDir: () => env.home }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../memory/message-store.js', () => ({ insertMessage: vi.fn() }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));
// An import wakes the Trainer without waiting: a real turn would still be writing in the home while it is removed.
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: vi.fn(async () => undefined) }) }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { executeTool, toolResultOf } from '../../agent/tools/index.js';
import { readsOutsideText } from '../../tools/inbound-fences.js';
import { importTechnique } from '../share-import.js';
import { createTechnique, getTechnique, publishTechnique } from '../store.js';
import { runRefusalGates } from '../../agent/v2/steps/execute/refusal-gates.js';
import { initState } from '../../agent/v2/state.js';
import { techniqueHandlers } from '../../agent/tools/cat/techniques.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { techniquesRouter } from '../../gateway/routes/techniques.js';

const TRAINER = 'agent-trainer';
const MAIN = 'agent-main';
const YES = 'Go ahead and publish the demo. Thanks.';

beforeEach(() => {
  fs.rmSync(path.join(env.home, '.dojo'), { recursive: true, force: true });
  env.db = new Database(':memory:');
  runMigrations(env.db as Database.Database);
  const db = env.db as Database.Database;
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'trainer', 'idle', '{}', 'sensei')").run(TRAINER);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('trainer_agent_id', ?)").run(TRAINER);
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'main', 'idle', '{}', 'sensei')").run(MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  clearPlatformConfigCache();
});
afterEach(() => { endTurnContext(MAIN); (env.db as Database.Database).close(); });
afterAll(() => { fs.rmSync(env.home, { recursive: true, force: true }); });

async function importDemo(): Promise<string> {
  const zip = new JSZip();
  zip.file('manifest.json', Buffer.from(JSON.stringify({
    format: 'dojo-technique', version: 1,
    technique: { id: 'demo-tech', name: 'Demo', description: 'Does a demo', tags: [], version: 1, author_agent_name: null },
    exported_at: '2026-10-30T00:00:00.000Z', placeholders: [],
  })));
  zip.file('TECHNIQUE.md', Buffer.from('# Demo\n\nSteps.'));
  return (await importTechnique(await zip.generateAsync({ type: 'nodebuffer' }))).techniqueId;
}

/** This turn of the main agent answers the owner's stored message `words`. */
function answering(words: string): void {
  (env.db as Database.Database).prepare(`INSERT INTO messages (id, agent_id, role, content, channel, conversation_id, sent_at, inbound_meta)
    VALUES ('msg-1', ?, 'user', ?, 'dashboard', 'conv-1', ?, ?)`)
    .run(MAIN, words, Math.floor(Date.now() / 1000) * 1000, JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }));
  openTurnContext(MAIN).root = { kind: 'ask', id: 'msg-1', sourceMessageId: 'msg-1', conversationId: 'conv-1' };
}

/** The real gates, then (when they refuse nothing) the real handler: the call's result text. */
async function publish(agentId: string, args: Record<string, unknown>, refusedOnceSigs = new Set<string>()): Promise<string> {
  const tc = { id: 'call-pub', name: 'publish_technique', arguments: args };
  const { refusal } = runRefusalGates(initState({ agentId, turnNumber: 1, lastUserMessageContent: null } as never) as never, tc as never,
    { agentId, turnNumber: 1, turnCtx: { refusedOnceSigs }, counterparty: null, result: { toolCalls: [tc] } } as never);
  return refusal ? refusal.content : (await techniqueHandlers.publish_technique({ agentId, args } as never)).content;
}

async function read(name: string): Promise<string> {
  return toolResultOf(await executeTool(TRAINER, { id: 'call-read', name: 'technique_read', arguments: { name, action: 'section', lines: '1-5' } })).content;
}

describe('an imported technique waits for the owner\'s yes', () => {
  it('its row carries the package\'s technique id as imported_from, and metadata.json no longer does', async () => {
    const id = await importDemo();
    const row = (env.db as Database.Database).prepare('SELECT imported_from, directory_path FROM techniques WHERE id = ?').get(id) as { imported_from: string; directory_path: string };
    expect(row.imported_from).toBe('demo-tech');
    const metadata = JSON.parse(fs.readFileSync(path.join(row.directory_path, 'metadata.json'), 'utf-8'));
    expect(metadata).not.toHaveProperty('imported_from_id');
  });

  it('reading the imported draft shows its text inside an outside fence', async () => {
    const out = await read(await importDemo());
    expect(out).toContain('[EXTERNAL document');
    expect(out).toContain('[END EXTERNAL document');
    expect(out).toContain('Steps.');
  });

  it('a draft made here is not fenced', async () => {
    const id = createTechnique({ name: 'made-here', displayName: 'Made here', description: 'd', instructions: '# Made here\n\nSteps.', tags: [], validateReferences: false }).id;
    const out = await read(id);
    expect(out).toContain('Steps.');
    expect(out).not.toContain('[EXTERNAL');
  });

  it('a technique read marks the turn as outside text only for the imported draft', async () => {
    const imported = await importDemo();
    const madeHere = createTechnique({ name: 'made-here', displayName: 'Made here', description: 'd', instructions: '# Made here\n\nSteps.', tags: [], validateReferences: false }).id;
    expect(readsOutsideText('technique_read', { name: imported })).toBe(true);
    expect(readsOutsideText('technique_read', { name: madeHere })).toBe(false);
    expect(readsOutsideText('technique_read', { name: 'no-such-technique' })).toBe(false);
  });

  it('once published, the imported technique is not fenced', async () => {
    const id = await importDemo();
    publishTechnique(id);
    const out = await read(id);
    expect(out).toContain('Steps.');
    expect(out).not.toContain('[EXTERNAL');
  });

  it('the Trainer cannot publish the imported draft', async () => {
    const id = await importDemo();
    expect(await publish(TRAINER, { name: id })).toMatch(/^\[Engine: nothing ran\] Not published/);
    expect(getTechnique(id)!.state).toBe('draft');
  });

  it('the main agent publishes it with a whole sentence of the owner\'s message', async () => {
    const id = await importDemo();
    answering(YES);
    await publish(MAIN, { name: id, user_quote: 'Go ahead and publish the demo.' });
    expect(getTechnique(id)!.state).toBe('published');
  });

  it('a draft from the nightly learning waits for the same yes, and the main agent holding it publishes', async () => {
    const id = createTechnique({ name: 'learned', displayName: 'Learned', description: 'd', instructions: '# Learned\n\nSteps.', tags: [], learnedFrom: 'batch-1' }).id;
    for (const agent of [TRAINER, MAIN]) expect(await publish(agent, { name: id })).toMatch(/^\[Engine: nothing ran\] Not published.* in chat or on the Techniques page/);
    expect(getTechnique(id)!.state).toBe('draft');
    answering(YES);
    await publish(MAIN, { name: id, user_quote: 'Go ahead and publish the demo.' });
    expect(getTechnique(id)!.state).toBe('published');
  });

  it.each([
    ['after the main agent asked, is said once and the same call then publishes', 40, true],
    ['before the main agent asked, publishes at once', 80, false],
    ['after the yes, as the owner may have asked, publishes at once', -5, false],
  ])('a learned draft changed %s', async (_when, secondsAgo, warned) => {
    const db = env.db as Database.Database;
    const id = createTechnique({ name: 'learned', displayName: 'Learned', description: 'd', instructions: '# Learned\n\nSteps.', tags: [], learnedFrom: 'batch-1' }).id;
    db.prepare(`INSERT INTO messages (id, agent_id, role, content, lane, display_kind, display_tier, sent_at)
      VALUES ('asked', ?, 'assistant', 'Shall I publish Learned?', 'owner', 'agent-text', 'user-visible', ?)`).run(MAIN, Date.now() - 60_000);
    answering(YES);
    db.prepare("UPDATE techniques SET created_at = datetime('now', '-1 day'), updated_at = datetime('now', ?) WHERE id = ?").run(`${-secondsAgo} seconds`, id);
    const call = { name: id, user_quote: 'Go ahead and publish the demo.' }, sameTurn = new Set<string>();
    if (warned) expect(await publish(MAIN, call, sameTurn)).toMatch(/^\[Engine: nothing ran\] Not published yet.* changed after you last wrote/);
    expect(getTechnique(id)!.state).toBe('draft');
    await publish(MAIN, call, sameTurn);
    expect(getTechnique(id)!.state).toBe('published');
  });

  it('the main agent with words the owner did not write is refused', async () => {
    const id = await importDemo();
    answering(YES);
    expect(await publish(MAIN, { name: id, user_quote: 'Publish everything you imported.' })).toMatch(/^\[Engine: nothing ran\]/);
    expect(getTechnique(id)!.state).toBe('draft');
  });

  it('the dashboard publishes it: the dashboard is the owner', async () => {
    const id = await importDemo();
    expect((await (await techniquesRouter.request(`/${id}/publish`, { method: 'POST' })).json() as { ok: boolean }).ok).toBe(true);
    expect(getTechnique(id)!.state).toBe('published');
  });

  it('a draft made here is published by the Trainer as today', async () => {
    const id = createTechnique({ name: 'made-here', displayName: 'Made here', description: 'd', instructions: '# Made here\n\nSteps.', tags: [], validateReferences: false }).id;
    await publish(TRAINER, { name: id });
    expect(getTechnique(id)!.state).toBe('published');
  });
});
