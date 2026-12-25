// A helper limited to a few tools by name cannot run one it was not offered.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MOST_RESTRICTIVE_GRANTS, cloneGrants } from '@dojo/shared';
import { scratchDojo, HELPER, MAIN, OPEN_SCOPE } from './scratch-dojo.js';

const grants = cloneGrants(MOST_RESTRICTIVE_GRANTS);
grants.tools.categories = '*';
grants.tools.allow = ['file_read'];
const dojo = await scratchDojo('named-list', {}, { ...OPEN_SCOPE, grants });

const PM = 'agent-pm';
beforeAll(async () => {
  const { getDb } = await import('../../../db/connection.js');
  const { clearPlatformConfigCache } = await import('../../../config/platform.js');
  const { PM_ALLOWED_TOOLS } = await import('../../../tracker/pm-agent.js');
  const managed = cloneGrants(grants);
  managed.tools.allow = [...PM_ALLOWED_TOOLS];
  getDb().prepare("INSERT INTO agents (id, name, status, config, classification, permissions, spawn_depth, created_by) VALUES (?, 'pm', 'idle', '{}', 'ronin', ?, 1, ?)")
    .run(PM, JSON.stringify({ ...OPEN_SCOPE, grants: managed }), MAIN);
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('pm_agent_id', ?)").run(PM);
  clearPlatformConfigCache();
});

describe('a named tool list', () => {
  it('leaves the project manager, who has one, its own refusal with its overseer verbs', async () => {
    const file = path.join(dojo.home, 'managed.txt');
    expect(await dojo.text(PM, 'file_write', { path: file, content: 'x' })).toMatch(/project manager \(overseer\).*Your overseer verbs are/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('refuses a built-in the list leaves out, and leaves the main agent alone', async () => {
    const file = path.join(dojo.home, 'note.txt');
    expect(await dojo.text(HELPER, 'file_write', { path: file, content: 'x' })).toMatch(/not accessible to this agent: file_write/);
    expect(fs.existsSync(file)).toBe(false);
    await dojo.text(MAIN, 'file_write', { path: file, content: 'x' });
    expect(await dojo.text(HELPER, 'file_read', { path: file })).toContain('x');
  });
});
