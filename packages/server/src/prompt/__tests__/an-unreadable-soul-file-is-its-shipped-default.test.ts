// A file-backed agent whose soul file cannot be read runs on that file's shipped default, never on a stored
// system row such as an owner notice.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { insertMessage } from '../../memory/message-store.js';
import { getHealerAgentId } from '../../config/platform.js';
import { getSoulContent, soulFileForAgent, substituteAgentName } from '../assembler.js';

const NOTICE = '[System (platform notice): Today\'s spending limit is reached.]';
const soulPath = (): string => path.join(homeDir(), '.dojo', 'prompts', 'HEALER-SOUL.md');

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT INTO agents (id, name, status, classification) VALUES (?, 'Healer', 'idle', 'sensei')").run(getHealerAgentId());
  insertMessage({ agentId: getHealerAgentId(), role: 'system', content: NOTICE } as Parameters<typeof insertMessage>[0]);
  fs.mkdirSync(path.dirname(soulPath()), { recursive: true });
  fs.writeFileSync(soulPath(), 'You are the Healer, a stub.');
  fs.chmodSync(soulPath(), 0o000);
});
afterAll(() => { fs.chmodSync(soulPath(), 0o644); fs.rmSync(soulPath(), { force: true }); });

describe('an unreadable soul file', () => {
  it('gives the agent its shipped default, not the notice row', () => {
    const healer = getHealerAgentId();
    const soul = getSoulContent(healer);
    expect(soul).toBe(substituteAgentName(soulFileForAgent(healer)!.fallback, healer));
    expect(soul).not.toContain('platform notice');
  });
});
