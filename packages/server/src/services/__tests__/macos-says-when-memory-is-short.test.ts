// The kernel's pressure level through the doors that use it: the spawn gate, a real spawn, and the scheduler's re-check.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:', closeDb: vi.fn() }));
const h = vi.hoisted(() => ({
  frames: [] as Array<{ type: string; data?: Record<string, unknown> }>, texts: [] as string[],
  freeMb: 8000, level: '1' as string | null,
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: (e: never) => { h.frames.push(e); }, stampPersistedRow: (e: unknown) => e }));
vi.mock('../imessage-bridge.js', () => ({ sendAlert: async (t: string) => { h.texts.push(t); } }));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()), isPrimaryAgent: (id: string) => id === 'main', getPrimaryAgentId: () => 'main',
}));
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  const run = (...a: unknown[]): string => {
    const line = [a[0], ...(Array.isArray(a[1]) ? a[1] : [])].join(' ');
    if (line === 'vm_stat') return `Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages active: ${(16384 - h.freeMb) * 64}.\nPages wired down: 0.\nPages occupied by compressor: 0.\n`;
    if (line.includes('memorystatus_vm_pressure_level')) { if (h.level === null) throw new Error('ETIMEDOUT'); return `${h.level}\n`; }
    return '';
  };
  return { ...real, default: { ...real, execSync: run, execFileSync: run }, execSync: run, execFileSync: run };
});
vi.mock('node:os', async (orig) => {
  const real = await orig<typeof import('node:os')>(); const totalmem = () => 16384 * 1048576;
  return { ...real, default: { ...real, totalmem }, totalmem };
});

import { runMigrations } from '../../db/migrations.js';
import { canSpawnAgent } from '../resource-monitor.js';
import { spawnAgent } from '../../agent/spawner.js';
import { kickMemoryRecheck, backgroundChecksSettled } from '../../scheduler/background-checks.js';
import { standingOwnerNotices } from '../../healer/owner-notice-kinds.js';

vi.setConfig({ testTimeout: 60_000 });
const tick = async () => { kickMemoryRecheck(); await backgroundChecksSettled(); };
const card = (): boolean => JSON.stringify(standingOwnerNotices()).includes('critically short of memory');

let now = Date.now();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now += 120_000);   // past the one-minute warning cooldown
  const d = mockDb.current = new Database(':memory:'); runMigrations(d);
  d.prepare("INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('cloud', 'Cloud', 'anthropic', 'api_key', 1)").run();
  d.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'cloud', 'M', 'm', '["chat","tools"]', 128000, 1)`).run();
  d.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('main', 'Main', 'm', 'idle', '{}')").run();
  d.prepare(`INSERT INTO agents (id, name, model_id, status, config, permissions) VALUES ('sub', 'Sub', 'm', 'idle', '{}', '{"can_spawn_agents":true}')`).run();
  Object.assign(h, { freeMb: 8000, level: '1' }); h.frames.length = h.texts.length = 0;
});
afterEach(() => { vi.useRealTimers(); mockDb.current!.close(); });

describe("macOS's pressure level decides", () => {
  it('critical refuses a helper of another agent; the main agent makes one, with a warning', async () => {
    h.level = '4';
    expect((await spawnAgent({ parentId: 'main', name: 'Helper', systemPrompt: 'Sort files.' })).warnings.join()).toContain('short of memory');
    await expect(spawnAgent({ parentId: 'sub', name: 'Other', systemPrompt: 'Help.' })).rejects.toThrow(/Spawn denied: .*Do the work yourself, or try again later\.$/);
    expect(h.frames.some((f) => f.type === 'resource:warning')).toBe(true);
  });
  it('normal, warning and an unread level refuse nobody and text nobody, whatever vm_stat says', () => {
    h.freeMb = 100;
    for (const l of ['1', '2', null, '', '0', '3', '4x']) { h.level = l; expect(canSpawnAgent().allowed).toBe(true); }
    expect(h.texts).toEqual([]);
  });
  it('one critical stretch of pressure is one text: warning and an unread level do not end it, normal does', async () => {
    for (const l of ['4', '2', '4', null, '4']) { h.level = l; canSpawnAgent(); await tick(); expect(card()).toBe(l !== '2'); }
    expect(h.texts).toHaveLength(1);
    h.level = '1'; await tick(); expect(card()).toBe(false);
    h.level = '4'; canSpawnAgent(); expect(h.texts).toHaveLength(2);
  });
});
